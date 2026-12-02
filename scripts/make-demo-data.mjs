// 生成演示用合成数据（不含任何真实财务信息）
// 用法（在仓库根目录）：node scripts/make-demo-data.mjs > demo-backup.json
//
// 输出格式与页面「导出备份」完全一致，因此有两种用法：
//   1. 打开页面 →「导入恢复」→ 选 demo-backup.json，立刻看到 24 期数据
//   2. node scripts/seed_historical.js 直接写进 Supabase
// 数据是固定种子生成的伪随机走势，每次结果一致。

const MONTHS = 24;              // 2024-01 ~ 2025-12
const START_YEAR = 2024;

// 固定种子的线性同余伪随机数
let seed = 20260101;
function random() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
function noise(scale) {
  return Math.round((random() * 2 - 1) * scale * 100) / 100;
}
function monthKey(index) {
  const year = START_YEAR + Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

const snapshots = [];
for (let i = 0; i < MONTHS; i += 1) {
  const month = monthKey(i);
  const cash = Math.round((42000 + i * 900 + noise(4200)) * 100) / 100;
  const fund = Math.round((92000 + i * 3100 + noise(8800)) * 100) / 100;
  const property = Math.round((1650000 + i * 2200) * 100) / 100;
  const credit = Math.round((6800 + noise(4800) + (i % 6 === 0 ? 9000 : 0)) * 100) / 100;
  const mortgage = Math.round((640000 - i * 3150) * 100) / 100;

  snapshots.push({
    id: `demo-${month}`,
    month,
    assets: [
      { id: `demo-cash-${month}`, name: "储蓄卡与活期", category: "cash", amount: Math.max(cash, 0) },
      { id: `demo-fund-${month}`, name: "指数基金", category: "investment", amount: Math.max(fund, 0) },
      { id: `demo-home-${month}`, name: "自住房产", category: "property", amount: property }
    ],
    liabilities: [
      { id: `demo-credit-${month}`, name: "信用卡待还", category: "credit", amount: Math.max(credit, 0) },
      { id: `demo-mortgage-${month}`, name: "住房贷款", category: "mortgage", amount: Math.max(mortgage, 0) }
    ],
    liquidity: {
      debtDue: Math.round((5200 + noise(600)) * 100) / 100,
      plannedExpense: i % 7 === 3 ? 32000 : i % 11 === 5 ? 15000 : 0,
      monthlyEssential: Math.round((11500 + noise(900)) * 100) / 100
    },
    note: ""
  });
}

const payload = {
  app: "衡录 · 家庭资产月结簿",
  version: 1,
  exportedAt: "2025-12-31T00:00:00.000Z",
  snapshots
};

process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
