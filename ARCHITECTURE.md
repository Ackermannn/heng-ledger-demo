# 衡录 · 架构说明

> 面向维护者：解释这个系统由哪些部分组成、请求怎么流动、数据存在哪里、边界在哪里。
> 想先跑起来看 [README.md](README.md)。

线上：<https://heng-ledger.vercel.app>

---

## 1. 一句话定位

一个**按月给家庭资产做快照**的单页应用：浏览器本地优先存储，登录后可同步到 Supabase，服务端只做"鉴权 + 校验 + 转发"，不保存任何业务数据。

## 2. 设计原则

| 原则 | 具体体现 |
|---|---|
| **本地优先** | 所有读写先落 `localStorage`；断网、未登录、后端挂掉都能正常记账 |
| **服务端无状态** | 不落库、不做 session、不做缓存；函数实例可以随时销毁 |
| **零运行时依赖** | 服务端只用 `node:http` + 原生 `fetch`，`@supabase/supabase-js` 仅脚本使用 |
| **无构建** | 前端是原生 ES Module，浏览器直接跑 `src/js/*.js`，改完刷新即生效 |
| **单一写入口** | 所有写库请求都经过 `POST /api/db/snapshots`，`service_role` 永不出现在浏览器 |
| **双层校验** | 前端 `normalizeSnapshot` 保证交互友好，服务端 `normalizeSnapshots` 是安全边界 |

## 3. 运行时拓扑

```
                   ┌──────────────────────────────┐
   浏览器          │  index.html                  │
   (无框架)        │  ├─ core.js   状态/持久化/格式化 │
                   │  ├─ render.js 纯渲染           │
                   │  ├─ editor.js 弹窗/导入导出     │
                   │  ├─ cloud.js  登录/同步        │
                   │  └─ main.js   事件装配         │
                   └───────────┬──────────────────┘
                               │ 1) 直接读写 localStorage
                               │ 2) 登录/刷新令牌 → supabase-js（anon key）
                               │ 3) 读写快照     → 本站 /api/*
                               ▼
              ┌────────────────────────────────────┐
              │  api/index.js  (Vercel 函数)        │
              │  └─ src/server.js  createApplication│
              │     · 鉴权 requireAuth             │
              │     · CSRF assertMutation          │
              │     · 校验 normalizeSnapshots      │
              │     · 静态资源 readAsset           │
              └───────────────┬────────────────────┘
                              │ service_role key（仅服务端环境变量）
                              ▼
              ┌────────────────────────────────────┐
              │  Supabase                          │
              │  · Auth      签发/校验用户令牌       │
              │  · PostgREST 三张表 + RLS           │
              │  · RPC       save_snapshot 事务     │
              └────────────────────────────────────┘
```

**两种运行形态**：

| 形态 | 入口 | 说明 |
|---|---|---|
| 本地开发 | `node src/server.js` | 起一个常驻 `http.Server`，端口取自 `PORT`（默认 4173） |
| 线上 | `api/index.js` | Vercel 函数，冷启动时构造一次应用，后续请求复用 |

两者共用同一个请求处理函数：`createApplication()` 返回 `{ server, config, sb, handler }`，本地把 `handler` 交给 `http.createServer`，Serverless 直接 `await handler(req, res)`。

## 4. 一次「保存到云端」的完整链路

```
点「保存到云端」
  │
  ├─ cloud.js  saveToCloud()
  │    POST /api/db/snapshots
  │    headers: Authorization: Bearer <supabase access_token>
  │             X-Heng-Client: 1
  │             Origin: <同源>
  │    body: { snapshots: [本地全部快照] }
  │
  ├─ server.js  handler
  │    1. assertMutation   —— 缺 X-Heng-Client 或 Origin 不符 → 403 CSRF_REJECTED
  │    2. configured?      —— 未配置 Supabase → 503 SUPABASE_NOT_CONFIGURED
  │    3. requireAuth      —— Bearer → Supabase /auth/v1/user → 无效则 401
  │    4. readJson         —— 非 JSON 415；超过 2 MB → 413
  │    5. 重复账期检查      —— 同批出现相同 month → 400 DUPLICATE_MONTH
  │    6. 逐条 normalizeSnapshots
  │         失败 → failed += 1，记录 { month, message }，继续下一条
  │    7. sb.saveSnapshot  → POST /rest/v1/rpc/save_snapshot（事务）
  │    8. 返回 { saved, failed, errors[] }
  │
  └─ 前端按结果弹提示（有失败时带出第一条原因）
```

**为什么逐条而不是整批失败**：46 期历史数据里只要有一条异常，整批回滚会让用户无法增量同步；逐条失败 + 明确原因更有操作性。

## 5. 后端

### 5.1 路由表（`src/server.js`）

| 方法 | 路径 | 作用 | 鉴权 |
|---|---|---|---|
| GET | `/api/health` | 健康检查，返回 `{ ok, storage }` | 无 |
| GET | `/api/auth/status` | 只反映服务端是否配置 Supabase（URL 截断，不泄漏完整地址） | 无 |
| GET | `/api/db/snapshots` | 读取当前用户全部快照 | Bearer |
| POST | `/api/db/snapshots` | 写入/覆盖快照（逐条事务） | Bearer + CSRF |
| GET/HEAD | `/`、`/index.html` | 首页，注入 `window.__SUPABASE_CONFIG__` | 无 |
| GET/HEAD | `/styles/*`、`/js/*` | 前端静态资源（300s 缓存） | 无 |
| GET/HEAD | `/favicon.ico` | 固定 204 | 无 |
| — | 其它 | 404 | — |

飞书时代的 `/auth/feishu/*`、`/api/cloud/*` 已随迁移删除，现在统一 404。

### 5.2 静态资源定位

```js
ASSET_ROOTS = [
  <cwd>/src/,            // 本地：cwd 是仓库根；Vercel：cwd 是函数目录
  <import.meta.url>/     // 兜底（打包后可能不存在）
]
```

Vercel 侧靠 `vercel.json` 的 `includeFiles: "src/**"` 把 `src/` 复制进函数包，因此函数里 `cwd/src/index.html` 存在；本地则天然指向仓库根。这一层抽象是为了让**同一份代码**在两种形态下都能找到资源。

### 5.3 安全边界

| 措施 | 位置 | 目的 |
|---|---|---|
| `service_role` 只在服务端环境变量 | Vercel Env / `.env` | 浏览器永远拿不到可绕过 RLS 的密钥 |
| CSRF：`X-Heng-Client` + Origin 同源 | `assertMutation` | 阻断跨站表单/脚本伪造写请求 |
| Bearer 令牌校验 | `requireAuth` → `/auth/v1/user` | 身份由 Supabase 判定，服务端不信任前端声明 |
| 双层校验 | `normalizeSnapshots` | 账期格式、分类白名单、金额范围、长度上限、条数上限 |
| 请求体 2 MB 上限 | `readJson` | 防止内存放大 |
| CSP / nosniff / DENY / no-referrer | `baseHeaders` | `default-src 'self'`，仅放行 jsDelivr（supabase-js）与 `*.supabase.co` |
| 路径穿越拦截 | 静态资源正则 + `..` 检查 | 只允许 `[A-Za-z0-9_-./]` 且不含 `..` |
| RLS | `sql/supabase_init.sql` | 即使有人拿到 anon key，也只能读写自己的行 |

### 5.4 错误约定

统一抛出 `HttpError(status, message, code)`，由 `errorResponse` 兜底：

- 4xx 透传 `message` 与 `code`（`CSRF_REJECTED`、`NOT_AUTHENTICATED`、`TOKEN_EXPIRED`、`DUPLICATE_MONTH`、`EMPTY_BODY`…）
- 5xx 只回 `"服务暂时不可用，请稍后重试"`，真实堆栈仅打印到服务端日志

## 6. 前端

### 6.1 模块依赖（单向，无环）

```
core.js  ──┬──> render.js ──> (被 editor/cloud 复用)
           ├──> editor.js ──┐
           └──> cloud.js  ──┴──> main.js（只做事件绑定与装配）
```

| 模块 | 职责 | 不做什么 |
|---|---|---|
| `core.js` | 常量、`state`/`refs`、localStorage、`normalizeSnapshot`、金额与日期格式化 | 不碰 DOM 业务、不发请求 |
| `render.js` | 把 `state` 画成 DOM（总览、SVG 趋势图、资产负债表、历史表、云端面板） | 不修改 `state`、不绑事件 |
| `editor.js` | 快照弹窗、增删账户行、JSON 导入导出、账期切换 | 不直接发请求 |
| `cloud.js` | 登录/登出、保存/读取、导入预览与冲突合并 | 不直接画界面（调用 `renderCloud`） |
| `main.js` | 事件绑定、滚动导航观察器、启动渲染 | 不含业务逻辑 |

**状态归属**：可变引用集中在 `core.js` 的 `refs`（`supabase`、`supabaseSession`、`editingId`、日历弹层）与 `state`（快照数组、选中项、指标、云端状态）。模块之间只通过这两个对象和导出函数交互，这是为了避免"谁都改 DOM、谁都改状态"的典型纠缠。

### 6.2 渲染流程

```
main.js 启动
  └─ render()
       ├─ sortedSnapshots() → 校正 selectedId
       ├─ renderPeriod / renderHistory（列表区）
       ├─ renderCloud（云端状态条）
       └─ 有选中快照时：
            renderSummary（净资产/环比）
            renderChart（内联 SVG，可点节点切期）
            renderAllocation（资产构成）
            renderBalanceSheet（按分类分组）
            renderLiquidity（短期偿付能力）
```

`render()` 是幂等的全量重绘：所有交互（切换账期、增删改、导入）最后都收敛到一次 `render()`。数据量在千行级别，不需要虚拟 DOM。

### 6.3 本地存储

- Key：`heng-ledger-snapshots-v1`，值为快照数组的 JSON
- 读取时逐条过 `normalizeSnapshot`，单条损坏不会拖垮整页（`try/catch` → 返回空数组）
- 写入失败（隐私模式/配额满）会回滚内存状态并提示，不会假装成功

## 7. 数据模型

```
auth.users (Supabase 托管)
    │ 1
    │
    │ n
snapshots ──────────────┐
  id            uuid PK  │ UNIQUE(user_id, period)
  user_id       uuid FK  │ CHECK period ~ '^\d{4}-(0[1-9]|1[0-2])$'
  period        text     │
  note          text     │
  debt_due      numeric(14,2)          ← 未来还款
  planned_expense numeric(14,2)        ← 大额支出
  monthly_essential numeric(14,2)      ← 必要开支
  updated_at / created_at
    │ 1
    ├──────── n  assets      (snapshot_id FK ON DELETE CASCADE, user_id, name, category, amount)
    └──────── n  liabilities (同上)
```

- **一期快照 = 当月所有账户的完整截面**，不做增量；修改历史月份就是整体覆盖
- 明细表不存业务 ID，写入即"全删全插"，保证与前端展示完全一致
- 写入走 `save_snapshot(p_user_id, p_period, …, p_assets jsonb, p_liabilities jsonb)`：`SECURITY DEFINER` 事务内 upsert 快照 + 重写明细，避免"快照更新了但明细只更新了一半"

## 8. 同步与冲突

### 8.1 自动同步

登录成功（`SIGNED_IN` 事件）后延迟 400ms：**先拉云端 → 再推本地**。目的是让新设备立刻拿到历史，同时把本机离线期间新增的月份补上去。

### 8.2 手动导入（预览式）

「从云端导入」不是直接覆盖，而是先预览再确认：

| 情况 | 处理 |
|---|---|
| 云端独有的月份 | 直接新增 |
| 同月且内容一致 | 沿用云端记录（按 `month + 账户/金额 + 资金安排 + 备注` 比较，**忽略 id 与 updatedAt**） |
| 同月但内容不同 | 视为冲突，由用户在弹窗里二选一：保留本机 / 采用云端 |

比较用 `snapshotContent()` 归一化后再比字符串，因此 id 不同、时间戳不同不会被误判为冲突。本机独有的月份永远保留——导入不会删数据。

### 8.3 已知取舍

- 后写覆盖先写，没有字段级合并；同一账号多设备同时改同一期，后者胜出
- 保存是"全量提交本地所有期"，`46` 期约 46 次 RPC，规模尚可；上千期时应改为差异提交

## 9. 校验规则（`src/validation.js`）

| 维度 | 约束 |
|---|---|
| 账期 | `^\d{4}-(0[1-9]\|1[0-2])$`，同批不重复 |
| 账户名 / 备注 | ≤80 / ≤500 字符，剔除控制字符，首尾 trim |
| 金额 | 数字或数字字符串，`0 ≤ x ≤ 1e15`，四舍五入到分 |
| 分类 | 资产 `cash/investment/receivable/property/other`；负债 `credit/mortgage/private/other` |
| 项目 ID | 一期内唯一（跨月可复用同一个 ID，这是同一账户的常规建模） |
| 数量 | 单批 ≤500 期、单期 ≤500 项、总计 ≤10000 项 |
| 完整性 | 一期至少一项资产或负债；`liquidity` 三个字段必填 |
| 时间 | `updatedAt` 可缺省（补当前时间），存在时必须可解析 |

## 10. 部署

| 形态 | 配置 | 触发方式 |
|---|---|---|
| Vercel（当前） | `vercel.json`：全路径 `rewrites` 到 `/api/index`，`includeFiles: "src/**"` | 推送到 `main` 自动部署 |
| 手动兜底 | `scripts/deploy-vercel.mjs` | `VERCEL_TOKEN=… npm run deploy`（纯 REST API，无需 CLI） |
| 自建主机 | `scripts/build.sh` + `run.sh` → `dist/`（产物含 `src/`、`run.sh`） | 手动部署，`PORT` 由环境变量指定 |

环境变量：`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`SUPABASE_ANON_KEY`（Vercel Project Env）；`APP_BASE_URL` 在 Vercel 上可缺省（回退 `VERCEL_URL`）。

## 11. 测试策略

| 文件 | 层次 | 手段 |
|---|---|---|
| `test/app.test.js` | 接口/安全 | 内存版 PostgREST + Auth 打桩，覆盖配置注入、401/403/413/415、校验逐条拒绝、覆盖写、Vercel 入口独立接管 |
| `test/validation.test.js` | 纯函数 | 直接断言 `normalizeSnapshots` 的每条规则 |
| `test/frontend.test.js` | 前端模块 | 用 Proxy 造最小 DOM，跑渲染、弹窗、导入导出、云端合并、清空 |

前端测试的存在理由：模块化拆分时曾出现"漏 import / 引用层级写错"，这类问题在浏览器里只会在用户真点下去时炸，静态检查又抓不到。现在它们会在 `npm test` 里直接失败。

## 12. 可演进方向

1. **纯静态化**：把 `/api/*` 换成前端直连 PostgREST + RLS，即可丢到任意静态托管，去掉函数层。
2. **差异同步**：按 `updatedAt` 只提交变更月份，替代全量提交。
3. **多账户/家庭共享**：现在 RLS 是 `user_id = auth.uid()`，加共享需要引入 `member` 表与更复杂的策略。
4. **账户维度趋势**：数据模型已按月存全量账户，但图表目前只画总资产/总负债/净资产；想画单账户曲线不需要改表结构。
