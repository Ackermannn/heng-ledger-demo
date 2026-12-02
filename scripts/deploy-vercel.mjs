// 把本项目部署到 Vercel（纯 REST API，不需要安装 vercel CLI）
//
// 用法（PowerShell）：
//   $env:VERCEL_TOKEN = "你的 token"
//   node scripts/deploy-vercel.mjs
//
// 可选环境变量：
//   VERCEL_PROJECT  项目名，默认 heng-ledger
//   VERCEL_TARGET   部署目标，production（默认）或 preview
//
// Supabase 的三项配置从本地 .env 读取，写入 Vercel 项目环境变量；
// 脚本不会打印它们的值。
import { readFile } from "node:fs/promises";
import path from "node:path";

const TOKEN = process.env.VERCEL_TOKEN;
const PROJECT = process.env.VERCEL_PROJECT || "heng-ledger";
const TARGET = process.env.VERCEL_TARGET || "production";
const API = "https://api.vercel.com";

if (!TOKEN) { console.error("缺少 VERCEL_TOKEN"); process.exit(1); }

// 只上传运行必需的文件：函数入口 + 服务端源码 + 前端静态资源
const FILES = [
  "package.json",
  "package-lock.json",
  "vercel.json",
  "api/index.js",
  "src/index.html",
  "src/server.js",
  "src/supabase.js",
  "src/validation.js",
  "src/js/core.js",
  "src/js/render.js",
  "src/js/editor.js",
  "src/js/cloud.js",
  "src/js/main.js",
  "src/styles/app.css"
];

const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"];

async function api(endpoint, { method = "GET", body } = {}) {
  const response = await fetch(`${API}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const detail = data?.error?.message || data?.message || text.slice(0, 300);
    throw new Error(`${method} ${endpoint} -> HTTP ${response.status}: ${detail}`);
  }
  return data;
}

async function readLocalEnv() {
  const file = path.resolve(".env");
  const values = {};
  const text = await readFile(file, "utf8").catch(() => "");
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match) values[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  return values;
}

async function ensureProject() {
  const existing = await api(`/v9/projects/${PROJECT}`).catch(() => null);
  if (existing?.id) { console.log(`项目已存在: ${PROJECT} (${existing.id})`); return existing; }
  const created = await api("/v11/projects", { method: "POST", body: { name: PROJECT, framework: null } });
  console.log(`已创建项目: ${created.name} (${created.id})`);
  return created;
}

async function ensureEnv(projectId, key, value) {
  const { envs = [] } = await api(`/v10/projects/${projectId}/env`);
  const hit = envs.find(item => item.key === key);
  const target = ["production", "preview", "development"];
  if (hit) {
    await api(`/v10/projects/${projectId}/env/${hit.id}`, { method: "PATCH", body: { value } });
    console.log(`  环境变量已更新: ${key}`);
  } else {
    await api(`/v10/projects/${projectId}/env`, { method: "POST", body: { key, value, type: "encrypted", target } });
    console.log(`  环境变量已创建: ${key}`);
  }
}

async function deploy(files) {
  const payload = {
    name: PROJECT,
    project: PROJECT,
    target: TARGET,
    files,
    projectSettings: { framework: null }
  };
  const deployment = await api("/v13/deployments", { method: "POST", body: payload });
  console.log(`部署已提交: ${deployment.id} (${deployment.url})`);
  return deployment;
}

async function waitFor(deploymentId, timeoutMs = 5 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const info = await api(`/v13/deployments/${deploymentId}`);
    const state = info.readyState || info.status || "UNKNOWN";
    if (state !== last) { console.log(`  状态: ${state}`); last = state; }
    if (state === "READY") return info;
    if (state === "ERROR" || state === "CANCELED") {
      const reason = info.errorMessage || info.errorCode || "未知原因";
      throw new Error(`部署失败: ${reason}`);
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error("部署超时（5 分钟）");
}

async function main() {
  console.log(`目标项目: ${PROJECT} · 目标环境: ${TARGET}`);
  const project = await ensureProject();

  const local = await readLocalEnv();
  console.log("同步 Supabase 配置到 Vercel：");
  const missing = [];
  for (const key of ENV_KEYS) {
    if (!local[key]) { missing.push(key); continue; }
    await ensureEnv(project.id, key, local[key]);
  }
  if (missing.length) console.warn(`  警告：本地 .env 缺少 ${missing.join(", ")}，部署后云端功能会不可用`);

  console.log("读取待上传文件：");
  const files = [];
  for (const file of FILES) {
    const data = await readFile(path.resolve(file), "utf8").catch(() => null);
    if (data === null) { console.warn(`  跳过（不存在）: ${file}`); continue; }
    files.push({ file, data });
  }
  console.log(`  ${files.length} 个文件，共 ${Math.round(files.reduce((sum, item) => sum + item.data.length, 0) / 1024)} KB`);

  const deployment = await deploy(files);
  const info = await waitFor(deployment.id);

  const url = info.url ? `https://${info.url}` : "";
  const alias = (info.alias || []).find(item => item.endsWith(".vercel.app")) || `${PROJECT}.vercel.app`;
  const me = await api("/v2/user");
  const scope = me?.user?.username || "dashboard";
  console.log("\n部署完成");
  console.log(`  唯一地址: ${url}`);
  console.log(`  正式地址: https://${alias}`);
  console.log(`  检查面板: https://vercel.com/${scope}/${PROJECT}`);
}

main().catch(error => {
  console.error(`\n部署失败: ${error.message}`);
  process.exit(1);
});
