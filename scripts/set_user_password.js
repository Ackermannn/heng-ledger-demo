// 给指定用户重设密码（Supabase admin API，不消耗邮件配额）
// 用法（PowerShell）：
//   $env:EMAIL="you@example.com"; $env:PASSWORD="新密码至少八位"
//   node scripts/set_user_password.js
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 从环境变量读取，不要把凭据写进代码
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }

const EMAIL = process.env.EMAIL;
const PASSWORD = process.env.PASSWORD;
if (!EMAIL || !PASSWORD) { console.error("缺少 EMAIL 或 PASSWORD 环境变量"); process.exit(1); }
if (PASSWORD.length < 8) { console.error("密码至少需要 8 位"); process.exit(1); }

const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

async function main() {
  const { data: { users }, error: listError } = await admin.auth.admin.listUsers();
  if (listError) { console.error("读取用户列表失败:", listError.message); process.exit(1); }

  const user = users.find(item => item.email === EMAIL);
  if (!user) { console.error(`没找到 ${EMAIL}`); process.exit(1); }
  console.log(`用户存在: ${user.id} | ${user.email}`);

  const { error } = await admin.auth.admin.updateUserById(user.id, { password: PASSWORD });
  if (error) { console.error("设置密码失败:", error.message); process.exit(1); }
  console.log(`✅ 密码已更新：${EMAIL}`);
}

main().catch(error => { console.error("失败:", error.message); process.exit(1); });
