import { refs, state, $, $$, dialog, cloudImportDialog, selectedSnapshot, sortedSnapshots } from './core.js';
import { render, renderChart, renderPeriodCalendar, closePeriodPopover, togglePeriodPopover, positionPeriodPopover } from './render.js';
import { openDialog, saveSnapshot, deleteSnapshot, importData, exportData, navigatePeriod, addAccountRow, copyPrevious, clearEditor } from './editor.js';
import { triggerCloudLogin, saveToCloud, previewCloudImport, logoutCloud, clearLocalData, applyCloudImport, submitCloudLogin, sendMagicLink, initializeCloud } from './cloud.js';

$("#cloud-connect").addEventListener("click", triggerCloudLogin);
$("#cloud-save").addEventListener("click", saveToCloud);
$("#cloud-import").addEventListener("click", previewCloudImport);
$("#cloud-logout").addEventListener("click", logoutCloud);
$("#cloud-clear-local").addEventListener("click", clearLocalData);
$("#close-cloud-import").addEventListener("click", () => cloudImportDialog.close());
$("#cancel-cloud-import").addEventListener("click", () => cloudImportDialog.close());
$("#confirm-cloud-import").addEventListener("click", applyCloudImport);
cloudImportDialog.addEventListener("click", event => { if (event.target === cloudImportDialog) cloudImportDialog.close(); });
cloudImportDialog.addEventListener("close", () => { state.cloudPreview = null; });

// 登录 dialog
const loginDialog = $("#cloud-login-dialog");
loginDialog.addEventListener("click", event => { if (event.target === loginDialog) loginDialog.close(); });
$("#close-cloud-login").addEventListener("click", () => loginDialog.close());
$("#cancel-cloud-login").addEventListener("click", () => loginDialog.close());
$("#cloud-login-form").addEventListener("submit", submitCloudLogin);
$("#cloud-login-magic-link").addEventListener("click", event => { event.preventDefault(); sendMagicLink(); });

$("#new-snapshot").addEventListener("click", () => openDialog());
$("#empty-create").addEventListener("click", () => openDialog());
$("#edit-selected").addEventListener("click", () => openDialog(selectedSnapshot()));
$("#previous-snapshot").addEventListener("click", () => navigatePeriod(-1));
$("#next-snapshot").addEventListener("click", () => navigatePeriod(1));
$("#period-display").addEventListener("click", togglePeriodPopover);
document.querySelector(".period-year-prev").addEventListener("click", () => { refs.periodPopoverYear -= 1; renderPeriodCalendar(refs.periodPopoverYear); });
document.querySelector(".period-year-next").addEventListener("click", () => { refs.periodPopoverYear += 1; renderPeriodCalendar(refs.periodPopoverYear); });
$("#period-jump-latest").addEventListener("click", () => {
  const snapshots = sortedSnapshots();
  if (!snapshots.length) return;
  refs.periodPopoverYear = Number(snapshots[snapshots.length - 1].month.slice(0, 4));
  renderPeriodCalendar(refs.periodPopoverYear);
  state.selectedId = snapshots[snapshots.length - 1].id;
  closePeriodPopover();
  render();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && refs.periodPopoverOpen) closePeriodPopover();
});
document.addEventListener("click", event => {
  if (!refs.periodPopoverOpen) return;
  const popover = $("#period-popover");
  if (!popover.contains(event.target) && event.target !== $("#period-display") && !$("#period-display").contains(event.target)) closePeriodPopover();
});
window.addEventListener("resize", () => { if (refs.periodPopoverOpen) positionPeriodPopover(); });
$("#print-button").addEventListener("click", () => window.print());
$("#snapshot-form").addEventListener("submit", saveSnapshot);
$("#copy-previous").addEventListener("click", copyPrevious);
$("#close-dialog").addEventListener("click", () => dialog.close());
$("#cancel-dialog").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
$("#trend-chart").addEventListener("click", event => {
  const node = event.target.closest(".chart-node");
  if (node) { state.selectedId = node.dataset.id; render(); }
});
$$('.segmented[aria-label="趋势指标"] .segment-button').forEach(button => button.addEventListener("click", () => { state.metric = button.dataset.metric; renderChart(sortedSnapshots()); }));
$$('.segmented[aria-label="时间范围"] .segment-button').forEach(button => button.addEventListener("click", () => { state.range = button.dataset.range; renderChart(sortedSnapshots()); }));
$$('[data-add-kind]').forEach(button => button.addEventListener("click", () => addAccountRow(button.dataset.addKind).querySelector("input").focus()));
$$(".account-editor").forEach(editor => editor.addEventListener("click", event => {
  const button = event.target.closest(".remove-account");
  if (!button) return;
  button.closest(".account-row").remove();
  if (!$(".account-row", editor)) clearEditor(editor);
}));
$("#history-body").addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === "select") { state.selectedId = id; render(); $("#overview").scrollIntoView({ behavior: "smooth" }); }
  if (action === "edit") openDialog(state.snapshots.find(snapshot => snapshot.id === id));
  if (action === "delete") deleteSnapshot(id);
});
$("#export-button").addEventListener("click", exportData);
$("#mobile-export").addEventListener("click", exportData);
$("#import-button").addEventListener("click", () => $("#import-file").click());
$("#mobile-import").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", event => importData(event.target.files[0]));
$$(".nav-button").forEach(button => button.addEventListener("click", () => {
  const target = document.getElementById(button.dataset.target);
  if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
}));

const observedSections = ["overview", "balance", "liquidity", "history"];
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible) return;
    $$(".nav-button").forEach(button => button.classList.toggle("active", button.dataset.target === visible.target.id));
  }, { rootMargin: "-15% 0px -55% 0px", threshold: [0, .1, .3] });
  observedSections.forEach(id => { const element = document.getElementById(id); if (element) observer.observe(element); });
}

render();
initializeCloud();