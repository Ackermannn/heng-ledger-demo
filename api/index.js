// Vercel 函数入口：复用本地 http 服务端的同一套路由与安全策略。
// 全局只初始化一次（冷启动时复用），后续请求共享 Supabase 客户端与已读入的 HTML。
import { createApplication } from "../src/server.js";

let appPromise = null;

function getApp() {
  if (!appPromise) {
    appPromise = createApplication({ env: process.env }).catch(error => {
      appPromise = null; // 初始化失败时让下一次请求重试
      throw error;
    });
  }
  return appPromise;
}

export default async function handler(req, res) {
  let app;
  try {
    app = await getApp();
  } catch (error) {
    console.error("初始化应用失败:", error?.message || error);
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ code: "INTERNAL_ERROR", message: "服务暂时不可用，请稍后重试" }));
    return;
  }
  await app.handler(req, res);
}
