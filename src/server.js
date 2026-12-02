import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SupabaseClient } from "./supabase.js";
import { normalizeSnapshots } from "./validation.js";

// 静态资源定位：本地开发时 cwd 是仓库根目录，Vercel 函数里 cwd 是函数目录，
// 两者都指向 <cwd>/src；模块相对路径作为兜底。
const ASSET_ROOTS = (() => {
  const roots = [pathToFileURL(path.join(process.cwd(), "src") + path.sep)];
  try {
    if (import.meta?.url) roots.push(new URL("./", import.meta.url));
  } catch { /* 打包后可能没有 import.meta.url */ }
  return roots;
})();

async function readAsset(relativePath) {
  for (const root of ASSET_ROOTS) {
    try { return await readFile(new URL(relativePath, root)); }
    catch { /* 换下一个根目录 */ }
  }
  return null;
}

class HttpError extends Error {
  constructor(status, message, code = "REQUEST_FAILED") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function loadLocalEnv() {
  const file = path.resolve(".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

export function loadConfig(env) {
  const port = Number(env.PORT || 4173);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT 无效");
  const appBaseUrl = (env.APP_BASE_URL || (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : `http://127.0.0.1:${port}`)).replace(/\/$/, "");
  const parsedBase = new URL(appBaseUrl);
  if (!["http:", "https:"].includes(parsedBase.protocol)) throw new Error("APP_BASE_URL 必须使用 HTTP 或 HTTPS");
  const supabaseUrl = env.SUPABASE_URL || "";
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || "";
  const configured = Boolean(supabaseUrl && serviceRoleKey);
  return {
    port,
    appBaseUrl,
    configured,
    supabaseUrl,
    serviceRoleKey,
    secureCookies: parsedBase.protocol === "https:"
  };
}

function baseHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    // 允许前端 script-src 'unsafe-inline'（supabase-js UMD）+ connect-src 到 Supabase REST
    // connect-src 用通配符，不绑定具体项目，换 Supabase 项目无需改代码
    "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://*.supabase.co https://supabase.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  };
}

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { ...baseHeaders(), "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(data));
}

function redirect(res, location) {
  res.writeHead(302, { ...baseHeaders(), "Cache-Control": "no-store", Location: location });
  res.end();
}

async function readJson(req) {
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "请求必须使用 JSON 格式", "INVALID_CONTENT_TYPE");
  }
  const buffers = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new HttpError(413, "数据超过 2 MB 限制", "PAYLOAD_TOO_LARGE");
    buffers.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(buffers).toString("utf8") || "{}"); }
  catch { throw new HttpError(400, "JSON 格式无效", "INVALID_JSON"); }
}

function assertMutation(req) {
  if (req.headers["x-heng-client"] !== "1") throw new HttpError(403, "请求来源无效", "CSRF_REJECTED");
  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try { parsed = new URL(origin); } catch { throw new HttpError(403, "请求来源无效", "CSRF_REJECTED"); }
    if (parsed.host !== req.headers.host) throw new HttpError(403, "请求来源无效", "CSRF_REJECTED");
  }
}

function errorResponse(res, error) {
  const safe = error && Number.isInteger(error.status) && error.status >= 400 && error.status < 600;
  if (!safe) console.error("服务端请求失败:", error?.message || error);
  sendJson(res, safe ? error.status : 500, {
    code: safe ? error.code || "REQUEST_FAILED" : "INTERNAL_ERROR",
    message: safe ? error.message : "服务暂时不可用，请稍后重试"
  });
}

/** 从 Authorization: Bearer xxx 验证用户身份 */
async function requireAuth(req, sb) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) throw new HttpError(401, "缺少登录凭证", "NOT_AUTHENTICATED");
  const token = auth.slice(7).trim();
  if (!token) throw new HttpError(401, "登录凭证无效", "NOT_AUTHENTICATED");
  const user = await sb.getUserFromToken(token);
  if (!user) throw new HttpError(401, "登录已过期，请重新登录", "TOKEN_EXPIRED");
  return user;
}

export async function createApplication({ env = process.env } = {}) {
  const config = loadConfig(env);
  const sb = config.configured ? new SupabaseClient(config.supabaseUrl, config.serviceRoleKey) : null;
  const html = await readAsset("index.html");
  if (!html) throw new Error("缺少 src/index.html");

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url, config.appBaseUrl);
      const pathname = url.pathname;

      // ---- Health ----
      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, { ok: true, storage: config.configured ? "supabase" : "local-only" });
        return;
      }

      // ---- Auth status（由前端 Supabase 直接管理，这里只反映服务端配置状态）----
      if (req.method === "GET" && pathname === "/api/auth/status") {
        sendJson(res, 200, {
          configured: config.configured,
          supabaseUrl: config.supabaseUrl ? `${config.supabaseUrl.slice(0, 20)}...` : "" // 不泄漏完整 URL
        });
        return;
      }

      // ---- Supabase snapshots ----
      if (req.method === "GET" && pathname === "/api/db/snapshots") {
        if (!config.configured) throw new HttpError(503, "Supabase 尚未配置", "SUPABASE_NOT_CONFIGURED");
        const user = await requireAuth(req, sb);
        const snapshots = await sb.listSnapshots(user.id);
        sendJson(res, 200, { snapshots });
        return;
      }

      if (req.method === "POST" && pathname === "/api/db/snapshots") {
        assertMutation(req);
        if (!config.configured) throw new HttpError(503, "Supabase 尚未配置", "SUPABASE_NOT_CONFIGURED");
        const user = await requireAuth(req, sb);
        const body = await readJson(req);
        const snapshots = Array.isArray(body?.snapshots) ? body.snapshots : (body && typeof body === "object" ? [body] : null);
        if (!snapshots || !snapshots.length) throw new HttpError(400, "至少传一个快照", "EMPTY_BODY");
        const months = new Set();
        for (const snapshot of snapshots) {
          if (months.has(snapshot?.month)) throw new HttpError(400, `存在重复账期：${snapshot.month}`, "DUPLICATE_MONTH");
          months.add(snapshot?.month);
        }
        let saved = 0;
        let failed = 0;
        const errors = [];
        for (const snapshot of snapshots) {
          let normalized;
          try {
            [normalized] = normalizeSnapshots([snapshot]);
          } catch (error) {
            failed += 1;
            if (errors.length < 20) errors.push({ month: String(snapshot?.month || ""), message: error.message });
            continue;
          }
          try {
            await sb.saveSnapshot(user.id, normalized);
            saved += 1;
          } catch (error) {
            failed += 1;
            if (errors.length < 20) errors.push({ month: normalized.month, message: error.message });
            console.warn("[db] 快照保存失败:", normalized.month, error.message);
          }
        }
        sendJson(res, 200, { saved, failed, errors });
        return;
      }

      // ---- 静态资源（CSS/JS）----
      const staticMatch = pathname.match(/^\/(styles|js)\/([a-zA-Z0-9_\-./]+)$/);
      if ((req.method === "GET" || req.method === "HEAD") && staticMatch) {
        const filename = staticMatch[2];
        if (filename.includes("..")) throw new HttpError(400, "非法路径", "BAD_PATH");
        const buf = await readAsset(`${staticMatch[1]}/${filename}`);
        if (!buf) throw new HttpError(404, "资源不存在", "NOT_FOUND");
        const mime = { ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8" }[path.extname(filename)] || "application/octet-stream";
        res.writeHead(200, { ...baseHeaders(), "Cache-Control": "public, max-age=300", "Content-Type": mime, "Content-Length": buf.length });
        res.end(req.method === "HEAD" ? undefined : buf);
        return;
      }

      // ---- 静态文件 ----
      if ((req.method === "GET" || req.method === "HEAD") && (pathname === "/" || pathname === "/index.html")) {
        // 把 anon key 注入 HTML 的 window.__SUPABASE_CONFIG__
        let htmlOut = html;
        if (config.configured) {
          // 把 SUPABASE_URL 和 ANON_KEY 注入 HTML（需要用户把 anon key 也加到环境变量）
          const anonKey = env.SUPABASE_ANON_KEY || "";
          const inject = `<script>window.__SUPABASE_CONFIG__=${JSON.stringify({ url: config.supabaseUrl, anonKey })}</script>`;
          htmlOut = html.toString("utf8").replace(
            /<\/body>/,
            `${inject}\n</body>`
          );
        }
        const buf = Buffer.from(htmlOut, "utf8");
        res.writeHead(200, { ...baseHeaders(), "Cache-Control": "no-cache", "Content-Type": "text/html; charset=utf-8", "Content-Length": buf.length });
        res.end(req.method === "HEAD" ? undefined : buf);
        return;
      }
      if ((req.method === "GET" || req.method === "HEAD") && pathname === "/favicon.ico") {
        res.writeHead(204, baseHeaders());
        res.end();
        return;
      }

      throw new HttpError(404, "请求的资源不存在", "NOT_FOUND");
    } catch (error) {
      if (!res.headersSent) errorResponse(res, error);
      else res.end();
    }
  };

  const server = http.createServer(handler);
  return { server, config, sb, handler };
}

async function main() {
  loadLocalEnv();
  const { server, config } = await createApplication();
  server.listen(config.port, "0.0.0.0", () => {
    const address = server.address();
    const label = config.configured ? `Supabase 已配置 (${config.supabaseUrl?.slice(0, 35)}...)` : "本地模式（未配置 Supabase）";
    console.log(`衡录已启动：${config.appBaseUrl}（监听 0.0.0.0:${address.port}，${label}）`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (entry && import.meta.url === entry) {
  main().catch(error => {
    console.error(`启动失败：${error.message}`);
    process.exit(1);
  });
}
