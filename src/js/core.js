// 基础模块：常量、状态、工具函数、本地持久化
// refs 对象统一管理跨模块读写的可变引用
export const refs = {
  supabase: null,
  supabaseSession: null,
  editingId: null,
  periodPopoverYear: new Date().getFullYear(),
  periodPopoverOpen: false
};

export function ensureSupabase() {
  if (refs.supabase) return refs.supabase;
  const SC = window.__SUPABASE_CONFIG__ || {};
  if (window.supabase && SC.url && SC.anonKey) {
    refs.supabase = window.supabase.createClient(SC.url, SC.anonKey, { auth: { autoRefreshToken: true, persistSession: true } });
  }
  return refs.supabase;
}

export const STORAGE_KEY = "heng-ledger-snapshots-v1";
export const CATEGORIES = {
  asset: [
    { id: "cash", label: "现金与活期", color: "#315f52" },
    { id: "investment", label: "投资资产", color: "#718e81" },
    { id: "receivable", label: "借出及应收", color: "#c4a45c" },
    { id: "property", label: "房产与车辆", color: "#b77a54" },
    { id: "other", label: "其他资产", color: "#8b9690" }
  ],
  liability: [
    { id: "credit", label: "信用卡与消费贷" },
    { id: "mortgage", label: "房贷与车贷" },
    { id: "private", label: "私人借款" },
    { id: "other", label: "其他负债" }
  ]
};
export const METRICS = {
  net: { label: "净资产", color: "#245649" },
  assets: { label: "总资产", color: "#2e86ab" },
  liabilities: { label: "总负债", color: "#d9683c" }
};

export const state = {
  snapshots: loadSnapshots(), selectedId: null, metric: "net", range: "all",
  cloud: { loaded: false, configured: false, connected: false, userName: null, loadError: false, userEmail: null },
  cloudPreview: null, cloudBusy: false
};
let toastTimer = null;

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const dialog = $("#snapshot-dialog");
export const cloudImportDialog = $("#cloud-import-dialog");
export const form = $("#snapshot-form");
export const monthInput = $("#snapshot-month");

export function uid() {
  return globalThis.crypto?.randomUUID?.() || `s-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

export function amount(value, field = "金额") {
  const number = Number(value || 0);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${field}必须是不小于 0 的有效数字`);
  return Math.round(number * 100) / 100;
}

export function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== "object" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month || "")) throw new Error("快照账期无效");
  const readItems = (items, kind) => {
    if (!Array.isArray(items)) throw new Error("账户数据格式无效");
    return items.map(item => {
      if (!item || typeof item !== "object" || !String(item.name || "").trim()) throw new Error("账户名称不能为空");
      const validCategories = CATEGORIES[kind].map(category => category.id);
      return {
        id: typeof item.id === "string" ? item.id : uid(),
        name: String(item.name).trim().slice(0, 80),
        category: validCategories.includes(item.category) ? item.category : "other",
        amount: amount(item.amount, "账户余额")
      };
    });
  };
  const liquidity = raw.liquidity && typeof raw.liquidity === "object" ? raw.liquidity : {};
  return {
    id: typeof raw.id === "string" ? raw.id : uid(),
    month: raw.month,
    assets: readItems(raw.assets || [], "asset"),
    liabilities: readItems(raw.liabilities || [], "liability"),
    liquidity: {
      debtDue: amount(liquidity.debtDue, "未来还款"),
      plannedExpense: amount(liquidity.plannedExpense, "大额支出"),
      monthlyEssential: amount(liquidity.monthlyEssential, "必要开支")
    },
    note: String(raw.note || "").slice(0, 500),
    updatedAt: raw.updatedAt || new Date().toISOString()
  };
}

export function loadSnapshots() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeSnapshot);
  } catch (error) {
    return [];
  }
}

export function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
    return true;
  } catch (error) {
    showToast("保存失败：浏览器本地存储不可用或空间不足", true);
    return false;
  }
}

export function sortedSnapshots() {
  return [...state.snapshots].sort((a, b) => a.month.localeCompare(b.month));
}

export function totals(snapshot) {
  const sum = items => items.reduce((total, item) => total + item.amount, 0);
  const assets = sum(snapshot.assets);
  const liabilities = sum(snapshot.liabilities);
  return { assets, liabilities, net: assets - liabilities };
}

export function money(value, dash = "—") {
  if (value === null || value === undefined || !Number.isFinite(value)) return dash;
  return new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

export function signedMoney(value) {
  if (value === null) return "—";
  return `${value > 0 ? "+" : ""}${money(value)}`;
}

export function monthLabel(month) {
  const [year, number] = month.split("-");
  return `${year} 年 ${Number(number)} 月`;
}

export function shortMonth(month) {
  const [year, number] = month.split("-");
  return `${year.slice(2)}/${number}`;
}

export function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function selectedSnapshot() {
  return state.snapshots.find(snapshot => snapshot.id === state.selectedId) || null;
}

export function showToast(message, error = false) {
  const toast = $("#toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle("error", error);
  toast.classList.add("show");
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}
