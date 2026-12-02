# 衡录 · 家庭资产月结簿

> **这是作品展示用的公开副本。** 仓库内所有财务数字均由 [`scripts/make-demo-data.mjs`](scripts/make-demo-data.mjs) 合成的虚假数据生成（24 期），与任何真实资产无关。

按月给家庭资产做一次「切片」：记下每个账户的余额和剩余负债，自动算出净资产、资产负债率、短期偿付能力和趋势。**不做流水记账**——每月只需更新一次数字。

- **本地优先**：数据先存浏览器 `localStorage`，断网、未登录、后端挂了都能记账
- **云端同步**：登录后同步到 Supabase，多设备共享，RLS 按用户隔离
- **可备份**：随时导出/导入完整 JSON
- **零构建**：前端是原生 ES Module，改完刷新即生效

线上实例：<https://heng-ledger.vercel.app>

## 30 秒看效果

```bash
node src/server.js          # 需要 Node ≥ 20；不配 .env 也能跑，进入纯本地模式
```

打开 <http://127.0.0.1:4173>，点左下角 **「导入恢复」**，选择仓库根目录的 **`demo-backup.json`** —— 立刻看到 24 期完整数据（净资产趋势、资产构成、资产负债表、短期偿付能力）。

> 演示文件与页面「导出备份」格式完全一致，所以这一步同时也验证了备份恢复功能。

## 技术栈

| 层 | 选择 | 说明 |
|---|---|---|
| 后端 | Node（`node:http` 手写路由） | **零运行时依赖**，不需要框架 |
| 前端 | 原生 ES Module | 无打包、无框架、无框架运行时 |
| 数据/鉴权 | Supabase（Auth + PostgREST + RPC） | 前端用 CDN 版 supabase-js |
| 部署 | Vercel Serverless 函数 | `api/index.js` 接管全部路由 |

## 几个值得一提的设计

- **服务端不存业务数据**：只做「鉴权 + 校验 + 转发」，函数实例可随时销毁；`service_role` 密钥永远不出现在浏览器。
- **双层校验**：前端 `normalizeSnapshot` 负责交互友好，服务端 `normalizeSnapshots` 才是安全边界（账期格式、分类白名单、金额范围、长度与条数上限）。
- **写入走事务 RPC**：`save_snapshot` 在一个事务里 upsert 快照并重写明细，避免「快照更新了但明细只更新一半」。
- **冲突按月份处理**：导入前先预览，同月内容不同才让用户二选一（比较时忽略 id 与时间戳，避免误判）。
- **39 项测试**：接口层用内存版 PostgREST 打桩，前端用 Proxy 造最小 DOM —— 后者专门防「模块漏导入」这类只在点击时才炸的问题。

详细设计（请求链路、数据模型、同步与冲突、安全边界）见 [**ARCHITECTURE.md**](ARCHITECTURE.md)。

## 本地开发

```bash
cp .env.example .env      # 填写 Supabase 三项配置；留空 = 纯本地模式
node src/server.js        # http://127.0.0.1:4173
npm test                  # 39 项测试
```

云端功能首次使用前，先在 Supabase SQL Editor 执行 [`sql/supabase_init.sql`](sql/supabase_init.sql)（建表 + RLS + 事务函数）。

可选：把演示数据写进云端

```bash
node scripts/make-demo-data.mjs > demo-backup.json
node scripts/seed_historical.js      # 需要 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY
```

## 目录

```
api/index.js          Vercel 函数入口
src/server.js         路由、静态资源、鉴权、CSRF
src/supabase.js       服务端数据层（service_role，原生 fetch）
src/validation.js     快照校验（写入前唯一防线）
src/js/               前端模块：core / render / editor / cloud / main
sql/                  建表、RLS、save_snapshot 事务函数
scripts/              演示数据生成、历史导入、部署脚本
demo-backup.json      合成演示数据（24 期）
```

## 许可

个人项目，代码可自由参考；演示数据可随意使用。
