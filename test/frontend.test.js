// 前端模块回归测试：用最小 DOM 打桩，验证各模块之间的导入与引用是完整的
// 这类问题的典型症状是 ReferenceError（漏 import）或 TypeError（引用层级写错），
// 只会在用户真的点下去的时候才炸，所以这里逐个把主要交互跑一遍。
import test from "node:test";
import assert from "node:assert/strict";

// ---------------------------------------------------------------------------
// 最小 DOM 打桩
// ---------------------------------------------------------------------------
const elements = new Map();
const created = [];

function makeElement(selector = "") {
  const target = {
    selector,
    dataset: {},
    __children: [],
    __handlers: new Map(),
    open: false
  };
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === "classList") {
        return { toggle() {}, add() {}, remove() {}, contains() { return false; } };
      }
      if (prop === "style") return {};
      if (prop === "querySelector") return child => element(String(child));
      if (prop === "querySelectorAll") return () => [];
      if (prop === "getBoundingClientRect") return () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 120, height: 40 });
      if (prop === "appendChild") return child => { t.__children.push(child); return child; };
      if (prop === "insertAdjacentHTML") return () => {};
      if (prop === "remove") return () => {};
      if (prop === "setAttribute") return () => {};
      if (prop === "focus") return () => {};
      if (prop === "scrollIntoView") return () => {};
      if (prop === "click") return () => { t.__clicked = true; };
      if (prop === "contains") return () => false;
      if (prop === "showModal") return () => { t.open = true; };
      if (prop === "close") return () => { t.open = false; };
      if (prop === "addEventListener") {
        return (type, handler) => {
          if (!t.__handlers.has(type)) t.__handlers.set(type, []);
          t.__handlers.get(type).push(handler);
        };
      }
      if (prop === "removeEventListener") return () => {};
      if (prop === "at") return undefined;
      return undefined;
    },
    set(t, prop, value) { t[prop] = value; return true; }
  });
}

function element(selector) {
  if (!elements.has(selector)) elements.set(selector, makeElement(selector));
  return elements.get(selector);
}

const storage = { current: "[]", removed: [] };
globalThis.localStorage = {
  getItem() { return storage.current; },
  setItem(key, value) { storage.current = value; storage.written = key; },
  removeItem(key) { storage.removed.push(key); storage.current = "[]"; }
};
globalThis.document = {
  querySelector: selector => element(selector),
  querySelectorAll: () => [],
  getElementById: id => element(`#${id}`),
  createElement: () => { const node = makeElement("created"); created.push(node); return node; },
  addEventListener() {},
  body: element("body"),
  documentElement: element("html")
};
globalThis.window = {
  innerWidth: 1200,
  innerHeight: 900,
  addEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  confirm: () => true,
  print() {}
};
globalThis.requestAnimationFrame = callback => callback(0);
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
URL.createObjectURL = () => "blob:stub";
URL.revokeObjectURL = () => {};

const { refs, state } = await import("../src/js/core.js");
const { render } = await import("../src/js/render.js");
const editor = await import("../src/js/editor.js");
const cloud = await import("../src/js/cloud.js");

// ---------------------------------------------------------------------------
// 测试数据
// ---------------------------------------------------------------------------
function snapshot(overrides = {}) {
  return {
    id: "snap-2026-01",
    month: "2026-01",
    assets: [{ id: "a1", name: "储蓄卡", category: "cash", amount: 100 }],
    liabilities: [{ id: "l1", name: "信用卡", category: "credit", amount: 10 }],
    liquidity: { debtDue: 0, plannedExpense: 0, monthlyEssential: 50 },
    note: "",
    updatedAt: "2026-01-31T00:00:00.000Z",
    ...overrides
  };
}

function reset(snapshots = [snapshot()]) {
  state.snapshots = snapshots;
  state.selectedId = snapshots.at(-1)?.id || null;
  state.cloudPreview = null;
  state.cloudBusy = false;
  storage.current = JSON.stringify(snapshots);
  storage.removed = [];
  created.length = 0;
  refs.editingId = null;
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------
test("有快照时 render() 能渲染总览、图表、资产负债表与历史表", () => {
  reset();
  assert.doesNotThrow(() => render());
  assert.match(element("#net-worth").textContent, /90\.00/);
  assert.match(element("#total-assets").textContent, /100\.00/);
  assert.equal(element("#empty-state").hidden, true);
  assert.equal(element("#snapshot-content").hidden, false);
});

test("没有快照时 render() 只渲染空状态，不触碰快照面板", () => {
  reset([]);
  assert.doesNotThrow(() => render());
  assert.equal(element("#empty-state").hidden, false);
  assert.equal(element("#snapshot-content").hidden, true);
  assert.equal(element("#edit-selected").disabled, true);
});

test("openDialog() 分别以新增和编辑模式打开弹窗", () => {
  reset();
  assert.doesNotThrow(() => editor.openDialog());
  assert.equal(refs.editingId, null);
  assert.equal(element("#snapshot-dialog").open, true);

  assert.doesNotThrow(() => editor.openDialog(snapshot()));
  assert.equal(refs.editingId, "snap-2026-01");
  assert.match(element("#dialog-title").textContent, /编辑/);
});

test("copyPrevious() 把最近一期的账户与资金安排复制进编辑器", () => {
  reset();
  assert.doesNotThrow(() => editor.copyPrevious());
  assert.equal(element("#debt-due").value, 0);
  assert.equal(element("#monthly-essential").value, 50);
});

test("navigatePeriod() 在账期之间前后切换", () => {
  reset([snapshot(), snapshot({ id: "snap-2026-02", month: "2026-02" })]);
  state.selectedId = "snap-2026-01";
  editor.navigatePeriod(1);
  assert.equal(state.selectedId, "snap-2026-02");
  editor.navigatePeriod(-1);
  assert.equal(state.selectedId, "snap-2026-01");
  editor.navigatePeriod(-1);
  assert.equal(state.selectedId, "snap-2026-01");
});

test("deleteSnapshot() 删除后回落到最后一期并持久化", () => {
  reset([snapshot(), snapshot({ id: "snap-2026-02", month: "2026-02" })]);
  editor.deleteSnapshot("snap-2026-02");
  assert.deepEqual(state.snapshots.map(item => item.month), ["2026-01"]);
  assert.equal(state.selectedId, "snap-2026-01");
  assert.equal(storage.written, "heng-ledger-snapshots-v1");
});

test("applyCloudImport() 默认保留本机冲突月份，并新增云端独有月份", () => {
  const local = snapshot();
  const remoteConflict = snapshot({ assets: [{ id: "a1", name: "储蓄卡", category: "cash", amount: 999 }] });
  const remoteOnly = snapshot({ id: "snap-2026-02", month: "2026-02" });
  reset([local]);
  state.cloudPreview = { snapshots: [remoteConflict, remoteOnly], conflicts: [remoteConflict], additions: [remoteOnly] };
  element('input[name="cloud-conflict-choice"]:checked').value = "local";

  assert.doesNotThrow(() => cloud.applyCloudImport());
  assert.deepEqual(state.snapshots.map(item => item.month).sort(), ["2026-01", "2026-02"]);
  assert.equal(state.snapshots.find(item => item.month === "2026-01").assets[0].amount, 100);
});

test("applyCloudImport() 选择云端版本时覆盖冲突月份", () => {
  const local = snapshot();
  const remoteConflict = snapshot({ assets: [{ id: "a1", name: "储蓄卡", category: "cash", amount: 999 }] });
  reset([local]);
  state.cloudPreview = { snapshots: [remoteConflict], conflicts: [remoteConflict], additions: [] };
  element('input[name="cloud-conflict-choice"]:checked').value = "cloud";

  assert.doesNotThrow(() => cloud.applyCloudImport());
  assert.equal(state.snapshots[0].assets[0].amount, 999);
});

test("clearLocalData() 会真正删除 localStorage 中的键", () => {
  reset();
  assert.doesNotThrow(() => cloud.clearLocalData());
  assert.deepEqual(storage.removed, ["heng-ledger-snapshots-v1"]);
  assert.equal(state.snapshots.length, 0);
});

test("exportData() 下载的备份文件带日期与中文文件名", () => {
  reset();
  assert.doesNotThrow(() => editor.exportData());
  const link = created.at(-1);
  assert.match(link.download, /^衡录-资产快照-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(link.__clicked, true);
});

test("importData() 用备份文件整体替换本地数据", async () => {
  reset();
  const backup = { app: "衡录 · 家庭资产月结簿", version: 1, snapshots: [snapshot({ id: "s1", month: "2025-12" })] };
  const file = new File([JSON.stringify(backup)], "backup.json", { type: "application/json" });
  await editor.importData(file);
  assert.deepEqual(state.snapshots.map(item => item.month), ["2025-12"]);
});

test("importData() 拒绝账期重复的备份文件", async () => {
  reset();
  const backup = { snapshots: [snapshot(), snapshot({ id: "dup" })] };
  const file = new File([JSON.stringify(backup)], "dup.json", { type: "application/json" });
  await editor.importData(file);
  assert.equal(state.snapshots.length, 1);
  assert.match(element("#toast").textContent, /重复账期/);
});

test("渲染云端面板不会因为缺少状态字段而报错", () => {
  reset();
  state.cloud = { loaded: false, configured: false, connected: false, userName: null, loadError: false };
  assert.doesNotThrow(() => render());
  assert.equal(element("#cloud-status").textContent, "正在检查云端连接");
});

process.on("exit", () => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});
