// 服务端接口测试：用内存版 Supabase（Auth + PostgREST 最小实现）打桩，
// 覆盖健康检查、前端配置注入、鉴权/CSRF、快照存取与逐条校验。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApplication, loadConfig } from "../src/server.js";

const SERVICE_KEY = "test-service-key";
const ANON_KEY = "test-anon-key";
const TOKEN = "valid-access-token";
const USER_ID = "user-0001";

// ---------------------------------------------------------------------------
// 内存版 Supabase
// ---------------------------------------------------------------------------
function createMockSupabase() {
  const db = { snapshots: [], assets: [], liabilities: [], seq: 0 };
  const calls = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock");
    const path = url.pathname;
    calls.push(`${req.method} ${path}`);

    const send = (status, payload) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    const reject = (status, message) => send(status, { message });

    if (req.headers.apikey !== SERVICE_KEY) return reject(401, "invalid api key");

    if (path === "/auth/v1/user") {
      const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
      if (token !== TOKEN) return reject(401, "invalid token");
      return send(200, { id: USER_ID, email: "tester@example.com" });
    }

    if (path === "/rest/v1/snapshots" && req.method === "GET") {
      const rows = db.snapshots
        .filter(row => row.user_id === (url.searchParams.get("user_id") || "").replace(/^eq\./, ""))
        .sort((a, b) => a.period.localeCompare(b.period));
      return send(200, rows);
    }

    if ((path === "/rest/v1/assets" || path === "/rest/v1/liabilities") && req.method === "GET") {
      const table = path.endsWith("assets") ? db.assets : db.liabilities;
      const filter = url.searchParams.get("snapshot_id") || "";
      const ids = filter.replace(/^in\.\(/, "").replace(/\)$/, "").split(",");
      return send(200, table.filter(row => ids.includes(row.snapshot_id)));
    }

    if (path === "/rest/v1/rpc/save_snapshot" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      let row = db.snapshots.find(item => item.user_id === input.p_user_id && item.period === input.p_period);
      if (!row) {
        db.seq += 1;
        row = { id: `snap-${db.seq}`, user_id: input.p_user_id, period: input.p_period, created_at: new Date().toISOString() };
        db.snapshots.push(row);
      }
      Object.assign(row, {
        note: input.p_note || "",
        debt_due: input.p_debt_due,
        planned_expense: input.p_planned_expense,
        monthly_essential: input.p_monthly_essential,
        updated_at: new Date().toISOString()
      });
      db.assets = db.assets.filter(item => item.snapshot_id !== row.id);
      db.liabilities = db.liabilities.filter(item => item.snapshot_id !== row.id);
      for (const asset of input.p_assets || []) {
        db.assets.push({ id: `asset-${db.assets.length + 1}`, snapshot_id: row.id, user_id: input.p_user_id, ...asset });
      }
      for (const liability of input.p_liabilities || []) {
        db.liabilities.push({ id: `liability-${db.liabilities.length + 1}`, snapshot_id: row.id, user_id: input.p_user_id, ...liability });
      }
      return send(200, row.id);
    }

    reject(404, `unknown route ${req.method} ${path}`);
  });

  return {
    server,
    db,
    calls,
    listen: () => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
    }),
    close: () => new Promise(resolve => server.close(resolve))
  };
}

// ---------------------------------------------------------------------------
// 应用打桩工具
// ---------------------------------------------------------------------------
async function bootApp(t, { configured = true } = {}) {
  const mock = configured ? createMockSupabase() : null;
  const supabaseUrl = mock ? await mock.listen() : "";
  const application = await createApplication({
    env: {
      NODE_ENV: "test",
      PORT: "0",
      APP_BASE_URL: "http://127.0.0.1",
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: configured ? SERVICE_KEY : "",
      SUPABASE_ANON_KEY: ANON_KEY
    }
  });
  const origin = await new Promise((resolve, reject) => {
    application.server.once("error", reject);
    application.server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${application.server.address().port}`));
  });
  t.after(async () => {
    await new Promise(resolve => application.server.close(resolve));
    if (mock) await mock.close();
  });
  return { origin, mock, application };
}

function request(origin, path, { method = "GET", body, token, client = true, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (client) init.headers["X-Heng-Client"] = "1";
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    const hasType = Object.keys(init.headers).some(key => key.toLowerCase() === "content-type");
    if (!hasType) init.headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return fetch(`${origin}${path}`, init);
}

function snapshotFixture(overrides = {}) {
  return {
    id: "snapshot-2026-01",
    month: "2026-01",
    assets: [
      { id: "asset-cash", name: "储蓄卡", category: "cash", amount: 10000.25 },
      { id: "asset-fund", name: "指数基金", category: "investment", amount: 5000 }
    ],
    liabilities: [{ id: "liability-card", name: "信用卡", category: "credit", amount: 1200 }],
    liquidity: { debtDue: 1200, plannedExpense: 0, monthlyEssential: 6000 },
    note: "测试快照",
    updatedAt: "2026-01-31T12:00:00.000Z",
    ...overrides
  };
}

// ---------------------------------------------------------------------------
// 配置与本地模式
// ---------------------------------------------------------------------------
test("未配置 Supabase 时没有报错，缺配置只是降级为本地模式", () => {
  const config = loadConfig({ NODE_ENV: "test" });
  assert.equal(config.configured, false);
  assert.equal(config.port, 4173);
  const https = loadConfig({ APP_BASE_URL: "https://heng.example.com" });
  assert.equal(https.secureCookies, true);
  assert.throws(() => loadConfig({ APP_BASE_URL: "ftp://heng.example.com" }), /HTTP 或 HTTPS/);
  assert.throws(() => loadConfig({ PORT: "99999" }), /PORT 无效/);
});

test("未配置时页面不注入 Supabase 配置，接口返回 503", async t => {
  const { origin } = await bootApp(t, { configured: false });

  const health = await request(origin, "/api/health", { client: false });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, storage: "local-only" });

  const status = await request(origin, "/api/auth/status", { client: false });
  assert.deepEqual(await status.json(), { configured: false, supabaseUrl: "" });

  const page = await request(origin, "/", { client: false });
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /新增月度快照/);
  assert.equal(html.includes("__SUPABASE_CONFIG__"), false);

  const snapshots = await request(origin, "/api/db/snapshots", { client: false, token: TOKEN });
  assert.equal(snapshots.status, 503);
  assert.equal((await snapshots.json()).code, "SUPABASE_NOT_CONFIGURED");
});

test("配置后把 Supabase 地址与 anon key 注入页面", async t => {
  const { origin, mock } = await bootApp(t);
  const page = await request(origin, "/", { client: false });
  const html = await page.text();
  const match = html.match(/window\.__SUPABASE_CONFIG__=(\{.*?\})<\/script>/);
  assert.ok(match, "页面应注入 __SUPABASE_CONFIG__");
  const injected = JSON.parse(match[1]);
  assert.equal(injected.url, mock.server.address() && `http://127.0.0.1:${mock.server.address().port}`);
  assert.equal(injected.anonKey, ANON_KEY);
  assert.equal(html.includes(SERVICE_KEY), false, "页面绝不能泄漏 service_role key");
});

// ---------------------------------------------------------------------------
// 鉴权与 CSRF
// ---------------------------------------------------------------------------
test("读写接口要求登录凭证与同源写标记", async t => {
  const { origin } = await bootApp(t);

  assert.equal((await request(origin, "/api/db/snapshots", { client: false })).status, 401);
  assert.equal((await request(origin, "/api/db/snapshots", { client: false, token: "stale" })).status, 401);

  const noClientHeader = await request(origin, "/api/db/snapshots", {
    method: "POST", body: { snapshots: [snapshotFixture()] }, token: TOKEN, client: false
  });
  assert.equal(noClientHeader.status, 403);
  assert.equal((await noClientHeader.json()).code, "CSRF_REJECTED");

  const crossOrigin = await request(origin, "/api/db/snapshots", {
    method: "POST", body: { snapshots: [snapshotFixture()] }, token: TOKEN, headers: { Origin: "https://evil.example.com" }
  });
  assert.equal(crossOrigin.status, 403);

  const sameOrigin = await request(origin, "/api/db/snapshots", {
    method: "POST", body: { snapshots: [snapshotFixture()] }, token: TOKEN, headers: { Origin: origin }
  });
  assert.equal(sameOrigin.status, 200);
});

// ---------------------------------------------------------------------------
// 存取
// ---------------------------------------------------------------------------
test("保存快照后能原样读回，并按账期升序返回", async t => {
  const { origin } = await bootApp(t);

  const first = await request(origin, "/api/db/snapshots", {
    method: "POST", token: TOKEN, body: { snapshots: [snapshotFixture({ month: "2026-02", id: "snapshot-2026-02" })] }
  });
  assert.deepEqual(await first.json(), { saved: 1, failed: 0, errors: [] });

  const second = await request(origin, "/api/db/snapshots", {
    method: "POST", token: TOKEN, body: { snapshots: [snapshotFixture()] }
  });
  assert.deepEqual(await second.json(), { saved: 1, failed: 0, errors: [] });

  const list = await request(origin, "/api/db/snapshots", { token: TOKEN });
  const { snapshots } = await list.json();
  assert.deepEqual(snapshots.map(item => item.month), ["2026-01", "2026-02"]);
  assert.deepEqual(snapshots[0].liquidity, { debtDue: 1200, plannedExpense: 0, monthlyEssential: 6000 });
  assert.equal(snapshots[0].assets.length, 2);
  assert.equal(snapshots[0].assets[0].amount, 10000.25);
  assert.equal(snapshots[0].liabilities[0].amount, 1200);
  assert.equal(snapshots[0].note, "测试快照");
  assert.ok(snapshots[0].updatedAt);
});

test("同一账期重复保存会覆盖明细而不是新增一期", async t => {
  const { origin, mock } = await bootApp(t);

  await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: { snapshots: [snapshotFixture()] } });
  const edited = snapshotFixture({ assets: [{ id: "asset-cash", name: "储蓄卡", category: "cash", amount: 18888.88 }] });
  const response = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: { snapshots: [edited] } });
  assert.deepEqual(await response.json(), { saved: 1, failed: 0, errors: [] });

  assert.equal(mock.db.snapshots.length, 1);
  assert.equal(mock.db.assets.length, 1);

  const { snapshots } = await (await request(origin, "/api/db/snapshots", { token: TOKEN })).json();
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].assets[0].amount, 18888.88);
});

test("单条对象也能直接保存，缺 updatedAt 时自动补当前时间", async t => {
  const { origin } = await bootApp(t);
  const { updatedAt, ...withoutTimestamp } = snapshotFixture();
  const response = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: withoutTimestamp });
  assert.deepEqual(await response.json(), { saved: 1, failed: 0, errors: [] });
});

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------
test("非法快照按条拒绝并给出原因，合法快照照常保存", async t => {
  const { origin, mock } = await bootApp(t);
  const batch = [
    snapshotFixture({ month: "2026-01" }),
    snapshotFixture({
      month: "2026-02",
      assets: [{ id: "bad", name: "异常账户", category: "cash", amount: -1 }]
    }),
    snapshotFixture({ month: "2026-03", assets: [], liabilities: [] })
  ];
  const response = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: { snapshots: batch } });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.saved, 1);
  assert.equal(result.failed, 2);
  assert.equal(result.errors.length, 2);
  assert.deepEqual(result.errors.map(item => item.month), ["2026-02", "2026-03"]);
  assert.match(result.errors[0].message, /不小于 0/);
  assert.equal(mock.db.snapshots.length, 1);
});

test("账期格式、分类与超长名称都会被拒绝", async t => {
  const { origin } = await bootApp(t);
  const cases = [
    snapshotFixture({ month: "2026-13" }),
    snapshotFixture({ month: "26-01" }),
    snapshotFixture({ assets: [{ id: "a", name: "异常", category: "unknown", amount: 1 }] }),
    snapshotFixture({ assets: [{ id: "a", name: "长".repeat(81), category: "cash", amount: 1 }] })
  ];
  for (const item of cases) {
    const response = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: { snapshots: [item] } });
    const result = await response.json();
    assert.equal(result.saved, 0, `${item.month} 不应被保存`);
    assert.equal(result.failed, 1);
  }
});

test("同一批请求里的重复账期整批拒绝", async t => {
  const { origin } = await bootApp(t);
  const response = await request(origin, "/api/db/snapshots", {
    method: "POST", token: TOKEN,
    body: { snapshots: [snapshotFixture(), snapshotFixture({ id: "another-id" })] }
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "DUPLICATE_MONTH");
});

test("空请求体与非 JSON 请求被拒绝", async t => {
  const { origin } = await bootApp(t);

  const empty = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: { snapshots: [] } });
  assert.equal(empty.status, 400);
  assert.equal((await empty.json()).code, "EMPTY_BODY");

  const wrongType = await request(origin, "/api/db/snapshots", {
    method: "POST", token: TOKEN, body: "month=2026-01", headers: { "Content-Type": "application/x-www-form-urlencoded" }
  });
  assert.equal(wrongType.status, 415);

  const brokenJson = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: "{not json" });
  assert.equal(brokenJson.status, 400);
  assert.equal((await brokenJson.json()).code, "INVALID_JSON");
});

test("超过 2 MB 的请求体被拒绝", async t => {
  const { origin } = await bootApp(t);
  const huge = JSON.stringify({ snapshots: [snapshotFixture({ note: "x".repeat(2 * 1024 * 1024) })] });
  const response = await request(origin, "/api/db/snapshots", { method: "POST", token: TOKEN, body: huge });
  assert.equal(response.status, 413);
});

// ---------------------------------------------------------------------------
// 迁移遗留
// ---------------------------------------------------------------------------
test("已下线的飞书路由与未知路径都返回 404", async t => {
  const { origin } = await bootApp(t);
  for (const path of ["/api/cloud/status", "/api/cloud/save", "/auth/feishu/start", "/auth/feishu/callback", "/nope"]) {
    const response = await request(origin, path, { client: false });
    assert.equal(response.status, 404, `${path} 应返回 404`);
  }
});

test("静态资源可访问，且路径穿越被挡住", async t => {
  const { origin } = await bootApp(t);
  const css = await request(origin, "/styles/app.css", { client: false });
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /text\/css/);

  const js = await request(origin, "/js/main.js", { client: false });
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);

  const traversal = await request(origin, "/js/..%2f..%2fpackage.json", { client: false });
  assert.equal(traversal.status, 404);
});

// ---------------------------------------------------------------------------
// Vercel 适配
// ---------------------------------------------------------------------------
test("Vercel 函数入口能独立接管请求（不依赖 http.Server）", async t => {
  const { default: vercelHandler } = await import("../api/index.js");
  assert.equal(typeof vercelHandler, "function");

  // 平台会把函数挂在自己的 HTTP 服务上，这里用原生 http 服务器模拟
  const server = http.createServer((req, res) => { vercelHandler(req, res); });
  const origin = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  const page = await request(origin, "/", { client: false });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /新增月度快照/);

  const health = await request(origin, "/api/health", { client: false });
  assert.equal(health.status, 200);

  const missing = await request(origin, "/nope", { client: false });
  assert.equal(missing.status, 404);
});
