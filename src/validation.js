const ASSET_CATEGORIES = new Set(["cash", "investment", "receivable", "property", "other"]);
const LIABILITY_CATEGORIES = new Set(["credit", "mortgage", "private", "other"]);
const MAX_SNAPSHOTS = 500;
const MAX_ITEMS_PER_SNAPSHOT = 500;
const MAX_TOTAL_ITEMS = 10000;

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.status = 400;
    this.code = "INVALID_DATA";
  }
}

function text(value, field, maxLength, allowEmpty = false) {
  if (typeof value !== "string") throw new ValidationError(`${field}格式无效`);
  const result = value.trim();
  if (!allowEmpty && !result) throw new ValidationError(`${field}不能为空`);
  if (result.length > maxLength) throw new ValidationError(`${field}不能超过 ${maxLength} 个字符`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(result)) throw new ValidationError(`${field}包含无效字符`);
  return result;
}

function id(value, field) {
  return text(value, field, 128);
}

export function moneyAmount(value, field) {
  if (!["number", "string"].includes(typeof value) || value === "" || (typeof value === "string" && !value.trim())) {
    throw new ValidationError(`${field}必须是不小于 0 的有效数字`);
  }
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0 || result > 1e15) {
    throw new ValidationError(`${field}必须是不小于 0 的有效数字`);
  }
  return Math.round((result + Number.EPSILON) * 100) / 100;
}

function normalizeItems(items, kind, snapshotMonth, seenIds) {
  if (!Array.isArray(items)) throw new ValidationError(`${snapshotMonth} 的账户数据格式无效`);
  if (items.length > MAX_ITEMS_PER_SNAPSHOT) throw new ValidationError(`${snapshotMonth} 的项目过多`);
  const categories = kind === "asset" ? ASSET_CATEGORIES : LIABILITY_CATEGORIES;
  return items.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new ValidationError("账户数据格式无效");
    const itemId = id(item.id, "项目 ID");
    if (seenIds.has(itemId)) throw new ValidationError(`存在重复的项目 ID：${itemId}`);
    seenIds.add(itemId);
    if (!categories.has(item.category)) throw new ValidationError(`项目“${item.name || itemId}”的分类无效`);
    return {
      id: itemId,
      name: text(item.name, "账户名称", 80),
      category: item.category,
      amount: moneyAmount(item.amount, "账户余额")
    };
  });
}

export function normalizeSnapshots(input) {
  if (!Array.isArray(input)) throw new ValidationError("快照数据必须是数组");
  if (input.length > MAX_SNAPSHOTS) throw new ValidationError(`一次最多处理 ${MAX_SNAPSHOTS} 期快照`);
  const snapshotIds = new Set();
  const months = new Set();
  let totalItems = 0;

  const snapshots = input.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ValidationError("快照数据格式无效");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month)) throw new ValidationError("快照账期无效");
    const snapshotId = id(raw.id, "快照 ID");
    if (snapshotIds.has(snapshotId)) throw new ValidationError(`存在重复的快照 ID：${snapshotId}`);
    if (months.has(raw.month)) throw new ValidationError(`存在重复账期：${raw.month}`);
    snapshotIds.add(snapshotId);
    months.add(raw.month);
    // 项目 ID 只在一期内唯一；同一个账户跨月沿用同一 ID 是正常写法
    const assets = normalizeItems(raw.assets, "asset", raw.month, new Set());
    const liabilities = normalizeItems(raw.liabilities, "liability", raw.month, new Set());
    totalItems += assets.length + liabilities.length;
    if (totalItems > MAX_TOTAL_ITEMS) throw new ValidationError("账户项目总数过多");
    if (!assets.length && !liabilities.length) throw new ValidationError(`${raw.month} 至少需要一项资产或负债`);
    if (!raw.liquidity || typeof raw.liquidity !== "object" || Array.isArray(raw.liquidity)) {
      throw new ValidationError(`${raw.month} 的近期资金安排格式无效`);
    }
    const updatedAt = raw.updatedAt ? new Date(raw.updatedAt) : new Date();
    if (Number.isNaN(updatedAt.getTime())) throw new ValidationError(`${raw.month} 的更新时间无效`);
    return {
      id: snapshotId,
      month: raw.month,
      assets,
      liabilities,
      liquidity: {
        debtDue: moneyAmount(raw.liquidity.debtDue, "未来还款"),
        plannedExpense: moneyAmount(raw.liquidity.plannedExpense, "大额支出"),
        monthlyEssential: moneyAmount(raw.liquidity.monthlyEssential, "必要开支")
      },
      note: text(raw.note || "", "备注", 500, true),
      updatedAt: updatedAt.toISOString()
    };
  });

  return snapshots.sort((a, b) => a.month.localeCompare(b.month));
}
