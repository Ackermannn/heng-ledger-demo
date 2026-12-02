import { refs, state, $, $$, CATEGORIES, uid, escapeHTML, normalizeSnapshot, amount, persist, sortedSnapshots, monthLabel, currentMonth, showToast, dialog, monthInput } from './core.js';
import { render } from './render.js';

export function categoryOptions(kind, selected) {
  return CATEGORIES[kind].map(category => `<option value="${category.id}" ${category.id === selected ? "selected" : ""}>${category.label}</option>`).join("");
}

export function editorHead() {
  return '<div class="account-editor-head"><span>账户 / 项目名称</span><span>分类</span><span>当前余额（元）</span><span></span></div>';
}

export function addAccountRow(kind, item = null) {
  const editor = $(kind === "asset" ? "#asset-editor" : "#liability-editor");
  $(".editor-empty", editor)?.remove();
  if (!$(".account-editor-head", editor)) editor.insertAdjacentHTML("afterbegin", editorHead());
  const row = document.createElement("div");
  row.className = "account-row";
  row.dataset.itemId = item?.id || uid();
  const defaultCategory = CATEGORIES[kind][0].id;
  row.innerHTML = `<input class="field-input account-name" type="text" maxlength="80" placeholder="${kind === "asset" ? "如：招商银行储蓄卡" : "如：信用卡剩余欠款"}" value="${escapeHTML(item?.name || "")}" aria-label="账户名称"><select class="field-select account-category" aria-label="账户分类">${categoryOptions(kind, item?.category || defaultCategory)}</select><input class="field-input account-amount" type="number" min="0" step="0.01" placeholder="0.00" value="${item ? item.amount : ""}" aria-label="账户余额"><button type="button" class="remove-account" aria-label="移除此项"><svg class="icon"><use href="#i-trash"/></svg></button>`;
  editor.appendChild(row);
  return row;
}

export function clearEditor(editor) {
  editor.innerHTML = '<div class="editor-empty">暂无项目，点击上方按钮添加。</div>';
}

export function openDialog(snapshot = null) {
  refs.editingId = snapshot?.id || null;
  $("#dialog-title").textContent = snapshot ? `编辑 ${monthLabel(snapshot.month)}快照` : "新增月度快照";
  $("#copy-previous").hidden = Boolean(snapshot) || !state.snapshots.length;
  monthInput.value = snapshot?.month || currentMonth();
  $("#debt-due").value = snapshot?.liquidity.debtDue ?? 0;
  $("#planned-expense").value = snapshot?.liquidity.plannedExpense ?? 0;
  $("#monthly-essential").value = snapshot?.liquidity.monthlyEssential ?? 0;
  $("#snapshot-note-input").value = snapshot?.note || "";
  clearEditor($("#asset-editor"));
  clearEditor($("#liability-editor"));
  if (snapshot) {
    snapshot.assets.forEach(item => addAccountRow("asset", item));
    snapshot.liabilities.forEach(item => addAccountRow("liability", item));
  } else {
    addAccountRow("asset");
    addAccountRow("liability");
  }
  if (!dialog.open) dialog.showModal();
  setTimeout(() => monthInput.focus(), 50);
}

export function copyPrevious() {
  const previous = sortedSnapshots().at(-1);
  if (!previous) return;
  clearEditor($("#asset-editor"));
  clearEditor($("#liability-editor"));
  previous.assets.forEach(item => addAccountRow("asset", { ...item, id: uid() }));
  previous.liabilities.forEach(item => addAccountRow("liability", { ...item, id: uid() }));
  $("#debt-due").value = previous.liquidity.debtDue;
  $("#planned-expense").value = previous.liquidity.plannedExpense;
  $("#monthly-essential").value = previous.liquidity.monthlyEssential;
  showToast(`已复制 ${monthLabel(previous.month)}的内容，请核对并更新余额`);
}

export function collectItems(kind) {
  const editor = $(kind === "asset" ? "#asset-editor" : "#liability-editor");
  const items = [];
  for (const row of $$(".account-row", editor)) {
    const name = $(".account-name", row).value.trim();
    const rawAmount = $(".account-amount", row).value.trim();
    if (!name && !rawAmount) continue;
    if (!name) throw new Error("有账户已填写余额，但尚未填写名称");
    if (!rawAmount) throw new Error(`请填写“${name}”的余额；不需要该项目可将其移除`);
    items.push({ id: row.dataset.itemId || uid(), name, category: $(".account-category", row).value, amount: amount(rawAmount, `“${name}”的余额`) });
  }
  return items;
}

export function saveSnapshot(event) {
  event.preventDefault();
  try {
    if (!monthInput.value) throw new Error("请选择记录月份");
    if (state.snapshots.some(snapshot => snapshot.month === monthInput.value && snapshot.id !== refs.editingId)) throw new Error("这个月份已经有快照，请直接编辑原有记录");
    const assets = collectItems("asset");
    const liabilities = collectItems("liability");
    if (!assets.length && !liabilities.length) throw new Error("请至少填写一项资产或负债");
    const existing = state.snapshots.find(snapshot => snapshot.id === refs.editingId);
    const snapshot = normalizeSnapshot({
      id: refs.editingId || uid(), month: monthInput.value, assets, liabilities,
      liquidity: { debtDue: $("#debt-due").value, plannedExpense: $("#planned-expense").value, monthlyEssential: $("#monthly-essential").value },
      note: $("#snapshot-note-input").value.trim(), updatedAt: new Date().toISOString()
    });
    if (existing) {
      const index = state.snapshots.findIndex(item => item.id === refs.editingId);
      state.snapshots[index] = snapshot;
    } else {
      state.snapshots.push(snapshot);
    }
    if (!persist()) return;
    state.selectedId = snapshot.id;
    dialog.close();
    render();
    showToast(existing ? "本期快照已更新" : `${monthLabel(snapshot.month)}快照已保存`);
  } catch (error) {
    showToast(error.message || "保存失败，请检查填写内容", true);
  }
}

export function deleteSnapshot(id) {
  const snapshot = state.snapshots.find(item => item.id === id);
  if (!snapshot || !window.confirm(`确定删除 ${monthLabel(snapshot.month)}的快照吗？\n\n此操作无法撤销，建议先导出备份。`)) return;
  const previous = state.snapshots;
  state.snapshots = state.snapshots.filter(item => item.id !== id);
  if (!persist()) { state.snapshots = previous; return; }
  if (state.selectedId === id) state.selectedId = sortedSnapshots().at(-1)?.id || null;
  render();
  showToast("快照已删除");
}

export function exportData() {
  if (!state.snapshots.length) { showToast("暂无快照可导出", true); return; }
  const payload = { app: "衡录 · 家庭资产月结簿", version: 1, exportedAt: new Date().toISOString(), snapshots: sortedSnapshots() };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `衡录-资产快照-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("备份文件已导出，请妥善保存");
}

export async function importData(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const records = Array.isArray(parsed) ? parsed : parsed.snapshots;
    if (!Array.isArray(records)) throw new Error("备份文件中没有找到快照数据");
    const snapshots = records.map(normalizeSnapshot);
    if (new Set(snapshots.map(snapshot => snapshot.month)).size !== snapshots.length) throw new Error("备份文件中存在重复账期");
    if (state.snapshots.length && !window.confirm(`导入将替换当前的 ${state.snapshots.length} 期记录，备份文件中共有 ${snapshots.length} 期。\n\n建议先导出当前数据。是否继续？`)) return;
    const previous = state.snapshots;
    state.snapshots = snapshots;
    if (!persist()) { state.snapshots = previous; return; }
    state.selectedId = sortedSnapshots().at(-1)?.id || null;
    render();
    showToast(`已成功恢复 ${snapshots.length} 期快照`);
  } catch (error) {
    showToast(`导入失败：${error.message || "文件格式不正确"}`, true);
  } finally {
    $("#import-file").value = "";
  }
}

export function navigatePeriod(direction) {
  const snapshots = sortedSnapshots();
  const index = snapshots.findIndex(snapshot => snapshot.id === state.selectedId);
  const next = snapshots[index + direction];
  if (next) { state.selectedId = next.id; render(); }
}
