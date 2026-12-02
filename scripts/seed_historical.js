// 把 demo-backup.json 里的合成演示数据批量导入当前用户
// 运行前确保 Supabase 里只有一个用户（或指定 TARGET_EMAIL）
import { readFileSync } from "node:fs";
import { SupabaseClient } from "../src/supabase.js";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }

const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
const raw = readFileSync(new URL("../demo-backup.json", import.meta.url), "utf8");
const parsed = JSON.parse(raw);
const snapshots = Array.isArray(parsed) ? parsed : parsed.snapshots;

async function main() {
  // 找唯一用户
  const { data: { users }, error } = await supabase.auth.admin.listUsers();
  if (error) { console.error("listUsers 失败:", error); process.exit(1); }
  if (!users.length) { console.error("Supabase 里没有用户，先添加一个"); process.exit(1); }
  if (users.length > 1) { console.warn(`⚠️ 有 ${users.length} 个用户，默认用第一个。可设 TARGET_EMAIL 指定`); }

  let user = users[0];
  if (process.env.TARGET_EMAIL) {
    const found = users.find(u => u.email === process.env.TARGET_EMAIL);
    if (!found) { console.error(`没找到 ${process.env.TARGET_EMAIL}`); process.exit(1); }
    user = found;
  }
  const userId = user.id;
  console.log(`目标用户: ${user.email} (${userId})`);

  const sb = new SupabaseClient(url, key);

  // 清空该用户已有的 snapshots（级联删 assets/liabilities）
  const { data: existing } = await supabase.from("snapshots").select("id").eq("user_id", userId);
  if (existing?.length) {
    console.log(`清理已有 ${existing.length} 期...`);
    await supabase.from("snapshots").delete().eq("user_id", userId);
  }

  console.log(`开始导入 ${snapshots.length} 期...\n`);
  const result = await sb.importBulk(userId, snapshots, (i, total) => {
    if (i % 10 === 0 || i === total) process.stdout.write(`  进度: ${i}/${total}\r`);
  });

  console.log(`\n完成 ✅ 成功 ${result.succeeded} 期，失败 ${result.failed} 期`);
  if (result.failed) { console.log("失败项见上方 warn 日志"); process.exit(1); }
}

main().catch(err => { console.error("失败:", err); process.exit(1); });
