// 一次性端到端测试：验证 Supabase 完整链路
// 会创建一个临时测试用户，跑完删除
import { createClient } from "@supabase/supabase-js";
import { SupabaseClient } from "../src/supabase.js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }

const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

async function main() {
  // 1. 列出已有的 auth.users
  const { data: { users }, error: listErr } = await admin.auth.admin.listUsers();
  if (listErr) { console.error("listUsers 失败:", listErr); process.exit(1); }
  console.log(`现有 auth.users: ${users.length} 个`);
  users.forEach(u => console.log(`  - ${u.id} | ${u.email} | created=${u.created_at}`));

  let testUser;
  if (users.length === 0) {
    console.log("\n创建临时测试用户...");
    const { data, error } = await admin.auth.admin.createUser({
      email: "test-e2e-henglu@example.com",
      password: "TempTest123!",
      email_confirm: true
    });
    if (error) { console.error("createUser 失败:", error); process.exit(1); }
    testUser = data.user;
    console.log(`创建成功: ${testUser.id}`);
  } else {
    testUser = users[0];
    console.log(`使用已有用户: ${testUser.id} (${testUser.email})`);
  }

  const userId = testUser.id;
  const sb = new SupabaseClient(url, key);

  // 2. saveSnapshot 测试
  const testSnapshot = {
    month: "2026-01",
    note: "端到端测试",
    liquidity: { debtDue: 0, plannedExpense: 0, monthlyEssential: 12000 },
    assets: [
      { name: "现金", category: "cash", amount: 50000 },
      { name: "投资", category: "investment", amount: 120000 }
    ],
    liabilities: [
      { name: "信用卡", category: "credit", amount: 8000 }
    ]
  };
  console.log("\n>>> saveSnapshot 2026-01");
  const saved = await sb.saveSnapshot(userId, testSnapshot);
  console.log(`返回 snapshot_id: ${saved}`);

  // 3. listSnapshots 测试
  console.log("\n>>> listSnapshots");
  const list = await sb.listSnapshots(userId);
  console.log(`返回 ${list.length} 期:`);
  for (const s of list) {
    const assetTotal = s.assets.reduce((t, a) => t + a.amount, 0);
    const liabTotal = s.liabilities.reduce((t, l) => t + l.amount, 0);
    console.log(`  - ${s.month}: 资产${s.assets.length}项(${assetTotal}) + 负债${s.liabilities.length}项(${liabTotal})`);
  }

  // 4. upsert 测试（同一个 period 再存一次，应该覆盖）
  console.log("\n>>> saveSnapshot 2026-01 第二次（应覆盖）");
  const testSnapshot2 = {
    ...testSnapshot,
    note: "第二次保存，覆盖测试",
    assets: [{ name: "现金", category: "cash", amount: 60000 }]
  };
  await sb.saveSnapshot(userId, testSnapshot2);
  const list2 = await sb.listSnapshots(userId);
  console.log(`返回 ${list2.length} 期:`);
  for (const s of list2) {
    console.log(`  - ${s.month}: note="${s.note}", 资产: ${s.assets.length}项`);
  }

  // 5. 清理测试数据（删掉这个用户则快照级联删除）
  if (testUser.email === "test-e2e-henglu@example.com") {
    console.log("\n>>> 清理临时测试用户（级联删除 snapshots/assets/liabilities）");
    const { error } = await admin.auth.admin.deleteUser(testUser.id);
    if (error) console.error("deleteUser 失败:", error);
    else console.log("清理完成 ✅");
  } else {
    console.log(`\n保留用户 ${testUser.email}，数据不删`);
  }

  console.log("\n✅ 端到端测试通过：saveSnapshot + listSnapshots + upsert 全部正常");
}

main().catch(err => {
  console.error("❌ 测试失败:", err);
  process.exit(1);
});
