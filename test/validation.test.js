// 服务端校验层测试：normalizeSnapshots 是写入数据库前的唯一防线
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSnapshots, moneyAmount, ValidationError } from "../src/validation.js";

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

const rejects = (input, pattern) => assert.throws(() => normalizeSnapshots(input), error => {
  assert.ok(error instanceof ValidationError, `应为 ValidationError，实际 ${error.constructor.name}`);
  assert.match(error.message, pattern);
  assert.equal(error.status, 400);
  return true;
});

test("合法快照被原样保留并按账期升序排序", () => {
  const result = normalizeSnapshots([
    snapshotFixture({ id: "snapshot-2026-03", month: "2026-03", assets: [{ id: "a3", name: "三月", category: "cash", amount: 3 }] }),
    snapshotFixture()
  ]);
  assert.deepEqual(result.map(item => item.month), ["2026-01", "2026-03"]);
  assert.equal(result[0].assets[0].amount, 10000.25);
  assert.equal(result[0].liabilities[0].amount, 1200);
  assert.deepEqual(result[0].liquidity, { debtDue: 1200, plannedExpense: 0, monthlyEssential: 6000 });
  assert.equal(result[0].updatedAt, "2026-01-31T12:00:00.000Z");
});

test("账期必须是 YYYY-MM 且同一批内不能重复", () => {
  rejects([snapshotFixture({ month: "2026-13" })], /账期无效/);
  rejects([snapshotFixture({ month: "2026-1" })], /账期无效/);
  rejects([snapshotFixture({ month: "" })], /账期无效/);
  rejects([snapshotFixture(), snapshotFixture({ id: "other-id" })], /重复账期/);
  rejects([snapshotFixture(), snapshotFixture({ id: "snapshot-2026-01", month: "2026-02" })], /重复的快照 ID/);
});

test("资产与负债的分类必须在白名单内", () => {
  rejects([snapshotFixture({ assets: [{ id: "a", name: "异常", category: "unknown", amount: 1 }] })], /分类无效/);
  rejects([snapshotFixture({ liabilities: [{ id: "l", name: "异常", category: "cash", amount: 1 }] })], /分类无效/);
  const result = normalizeSnapshots([snapshotFixture({
    liabilities: [
      { id: "l1", name: "信用卡", category: "credit", amount: 1 },
      { id: "l2", name: "房贷", category: "mortgage", amount: 1 },
      { id: "l3", name: "私人借款", category: "private", amount: 1 },
      { id: "l4", name: "其他", category: "other", amount: 1 }
    ]
  })]);
  assert.equal(result[0].liabilities.length, 4);
});

test("金额必须是不小于 0 的数字，并四舍五入到分", () => {
  rejects([snapshotFixture({ assets: [{ id: "a", name: "异常", category: "cash", amount: -1 }] })], /不小于 0/);
  rejects([snapshotFixture({ assets: [{ id: "a", name: "异常", category: "cash", amount: "" }] })], /不小于 0/);
  rejects([snapshotFixture({ assets: [{ id: "a", name: "异常", category: "cash", amount: "abc" }] })], /不小于 0/);
  rejects([snapshotFixture({ assets: [{ id: "a", name: "异常", category: "cash", amount: 1e16 }] })], /不小于 0/);
  const [snapshot] = normalizeSnapshots([snapshotFixture({
    assets: [{ id: "a", name: "零钱", category: "cash", amount: "0.005" }],
    liabilities: []
  })]);
  assert.equal(snapshot.assets[0].amount, 0.01);
  assert.equal(moneyAmount(12.345, "金额"), 12.35);
  assert.equal(moneyAmount(0, "金额"), 0);
});

test("同一期内项目 ID 不能重复，跨期可以复用", () => {
  rejects([snapshotFixture({
    assets: [
      { id: "same", name: "A", category: "cash", amount: 1 },
      { id: "same", name: "B", category: "cash", amount: 2 }
    ]
  })], /重复的项目 ID/);

  const shared = snapshotFixture();
  const nextMonth = snapshotFixture({ id: "snapshot-2026-02", month: "2026-02", assets: [shared.assets[0]] });
  const result = normalizeSnapshots([snapshotFixture(), nextMonth]);
  assert.deepEqual(result.map(item => item.month), ["2026-01", "2026-02"]);
  assert.equal(result[1].assets[0].id, "asset-cash");
});

test("账户名称与备注的长度、控制字符都要受限", () => {
  rejects([snapshotFixture({ assets: [{ id: "a", name: "", category: "cash", amount: 1 }] })], /账户名称不能为空/);
  rejects([snapshotFixture({ assets: [{ id: "a", name: "长".repeat(81), category: "cash", amount: 1 }] })], /不能超过 80 个字符/);
  rejects([snapshotFixture({ note: "长".repeat(501) })], /备注不能超过 500 个字符/);
  rejects([snapshotFixture({ assets: [{ id: "a", name: "带\u0001控制符", category: "cash", amount: 1 }] })], /包含无效字符/);
  const [snapshot] = normalizeSnapshots([snapshotFixture({ note: "", assets: [{ id: "a", name: "  空格  ", category: "cash", amount: 1 }] })]);
  assert.equal(snapshot.assets[0].name, "空格");
  assert.equal(snapshot.note, "");
});

test("一期内至少要有一项资产或负债", () => {
  rejects([snapshotFixture({ assets: [], liabilities: [], liquidity: { debtDue: 0, plannedExpense: 0, monthlyEssential: 0 } })], /至少需要一项/);
});

test("近期资金安排字段必须齐全且合法", () => {
  rejects([snapshotFixture({ liquidity: undefined })], /近期资金安排格式无效/);
  rejects([snapshotFixture({ liquidity: [] })], /近期资金安排格式无效/);
  rejects([snapshotFixture({ liquidity: { debtDue: -1, plannedExpense: 0, monthlyEssential: 0 } })], /未来还款/);
});

test("缺省 updatedAt 时补当前时间，非法时间仍然拒绝", () => {
  const [snapshot] = normalizeSnapshots([snapshotFixture({ updatedAt: undefined })]);
  assert.ok(!Number.isNaN(new Date(snapshot.updatedAt).getTime()));
  rejects([snapshotFixture({ updatedAt: "not-a-date" })], /更新时间无效/);
});

test("批量与单期的数量上限生效", () => {
  const many = Array.from({ length: 501 }, (_, index) => snapshotFixture({
    id: `snapshot-${index}`,
    month: `2026-${String((index % 12) + 1).padStart(2, "0")}`
  }));
  rejects(many, /一次最多处理 500 期快照/);

  const tooManyItems = Array.from({ length: 501 }, (_, index) => ({ id: `a-${index}`, name: `账户${index}`, category: "cash", amount: 1 }));
  rejects([snapshotFixture({ assets: tooManyItems })], /项目过多/);
});

test("整体不是数组时拒绝", () => {
  assert.throws(() => normalizeSnapshots({}), /必须是数组/);
  assert.throws(() => normalizeSnapshots(null), /必须是数组/);
});
