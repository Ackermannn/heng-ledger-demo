import { refs, state, $, STORAGE_KEY, ensureSupabase, normalizeSnapshot, persist, sortedSnapshots, selectedSnapshot, showToast, monthLabel, cloudImportDialog } from './core.js';
import { render, renderCloud } from './render.js';
export async function cloudRequest(path, { method = "GET", body, requireAuth = true } = {}) {
  const headers = { "X-Heng-Client": "1" };
  if (requireAuth && refs.supabaseSession?.access_token) {
    headers["Authorization"] = `Bearer ${refs.supabaseSession.access_token}`;
  }
  const options = { method, credentials: "same-origin", headers };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) {
      state.cloud.connected = false;
      renderCloud();
    }
    const error = new Error(payload.message || `请求失败（${response.status}）`);
    error.code = payload.code;
    throw error;
  }
  return payload;
}

export async function loadCloudStatus() {
  try {
    const status = await cloudRequest("/api/auth/status", { requireAuth: false });
    state.cloud = { ...status, userEmail: refs.supabaseSession?.user?.email || null };
    if (refs.supabaseSession) {
      state.cloud.connected = true;
      state.cloud.userName = refs.supabaseSession.user?.user_metadata?.name || refs.supabaseSession.user?.email?.split("@")[0] || "Supabase 用户";
    } else {
      state.cloud.connected = false;
      state.cloud.userName = null;
    }
    state.cloud.loaded = true;
    state.cloud.loadError = false;
  } catch {
    state.cloud = { ...state.cloud, loaded: true, configured: false, connected: false, loadError: true };
  }
  renderCloud();
}

export async function saveToCloud(silent = false) {
  if (!silent && (state.cloudBusy || !state.cloud.connected)) return;
  if (!state.snapshots.length) { if (!silent) showToast("暂无快照可保存", true); return; }
  if (!silent) { state.cloudBusy = true; renderCloud(); }
  try {
    const result = await cloudRequest("/api/db/snapshots", { method: "POST", body: { snapshots: sortedSnapshots() } });
    if (!silent) {
      const detail = result.errors?.length ? `：${result.errors[0].month} ${result.errors[0].message}` : "";
      showToast(`已保存 ${result.saved} 期快照到云端${result.failed ? `（${result.failed} 期失败${detail}）` : ""}`, Boolean(result.failed));
    }
  } catch (error) {
    if (!silent) showToast(`保存失败：${error.message}`, true);
  } finally {
    if (!silent) { state.cloudBusy = false; renderCloud(); }
  }
}

export async function pullFromCloud(silent = false) {
  if (!silent && (state.cloudBusy || !state.cloud.connected)) return;
  if (!silent) { state.cloudBusy = true; renderCloud(); }
  try {
    const result = await cloudRequest("/api/db/snapshots");
    const cloud = result.snapshots.map(normalizeSnapshot);
    if (!cloud.length) { if (!silent) showToast("云端还没有快照"); return; }
    const localByMonth = new Map(state.snapshots.map(s => [s.month, s]));
    let mergedCount = 0;
    for (const snap of cloud) {
      const existing = localByMonth.get(snap.month);
      if (!existing) {
        state.snapshots.push(snap);
        mergedCount++;
      } else if (snap.updatedAt && (!existing.updatedAt || snap.updatedAt > existing.updatedAt)) {
        Object.assign(existing, snap);
        mergedCount++;
      }
    }
    state.snapshots.sort((a, b) => a.month.localeCompare(b.month));
    persist();
    if (!silent) showToast(`已从云端同步 ${cloud.length} 期（合并 ${mergedCount} 期）`);
    if (silent && mergedCount) render();
  } catch (error) {
    if (!silent) showToast(`读取失败：${error.message || "云端数据格式不正确"}`, true);
  } finally {
    if (!silent) { state.cloudBusy = false; renderCloud(); }
  }
}

export async function logoutCloud() {
  if (state.cloudBusy || !window.confirm("确定退出云端登录吗？\n\n本机数据与云端数据都会保留。")) return;
  state.cloudBusy = true;
  renderCloud();
  try {
    if (ensureSupabase()) await ensureSupabase().auth.signOut();
    refs.supabaseSession = null;
    state.cloud = { ...state.cloud, connected: false, userName: null, userEmail: null };
    showToast("已退出云端登录");
  } catch (error) {
    showToast(`退出失败：${error.message}`, true);
  } finally {
    state.cloudBusy = false;
    renderCloud();
  }
}

export function snapshotContent(snapshot) {
  const items = list => list.map(item => ({ name: item.name, category: item.category, amount: item.amount }));
  return JSON.stringify({
    month: snapshot.month,
    assets: items(snapshot.assets),
    liabilities: items(snapshot.liabilities),
    liquidity: snapshot.liquidity,
    note: snapshot.note
  });
}

export async function previewCloudImport() {
  if (state.cloudBusy || !state.cloud.connected) return;
  state.cloudBusy = true;
  renderCloud();
  try {
    const result = await cloudRequest("/api/db/snapshots");
    const snapshots = result.snapshots.map(normalizeSnapshot);
    if (new Set(snapshots.map(snapshot => snapshot.month)).size !== snapshots.length) throw new Error("云端数据存在重复账期");
    if (!snapshots.length) { showToast("云端还没有快照"); return; }


    const localByMonth = new Map(state.snapshots.map(snapshot => [snapshot.month, snapshot]));
    const conflicts = snapshots.filter(snapshot => {
      const local = localByMonth.get(snapshot.month);
      return local && snapshotContent(local) !== snapshotContent(snapshot);
    });
    const additions = snapshots.filter(snapshot => !localByMonth.has(snapshot.month));
    state.cloudPreview = { snapshots, conflicts, additions };
    $("#cloud-import-summary").textContent = `即将读取云端的 ${snapshots.length} 期记录；本机独有的月份会保留，相同内容的记录会沿用云端 ID 以便后续保存。`;
    $("#cloud-total-count").textContent = snapshots.length;
    $("#cloud-new-count").textContent = additions.length;
    $("#cloud-conflict-count").textContent = conflicts.length;
    $("#cloud-conflicts").hidden = !conflicts.length;
    $("#cloud-conflict-policy").hidden = !conflicts.length;
    $("#cloud-conflict-list").innerHTML = conflicts.map(snapshot => `<li>${monthLabel(snapshot.month)}</li>`).join("");
    $('input[name="cloud-conflict-choice"][value="local"]').checked = true;
    if (!cloudImportDialog.open) cloudImportDialog.showModal();
  } catch (error) {
    showToast(`读取失败：${error.message || "云端数据格式不正确"}`, true);
  } finally {
    state.cloudBusy = false;
    renderCloud();
  }
}

export function applyCloudImport() {
  const preview = state.cloudPreview;
  if (!preview) return;
  const policy = $('input[name="cloud-conflict-choice"]:checked')?.value || "local";
  const selectedMonth = selectedSnapshot()?.month;
  const byMonth = new Map(state.snapshots.map(snapshot => [snapshot.month, snapshot]));
  let replaced = 0;
  let kept = 0;
  for (const remote of preview.snapshots) {
    const local = byMonth.get(remote.month);
    if (!local) {
      byMonth.set(remote.month, remote);
    } else if (snapshotContent(local) === snapshotContent(remote)) {
      byMonth.set(remote.month, remote);
    } else if (policy === "cloud") {
      byMonth.set(remote.month, remote);
      replaced += 1;
    } else {
      kept += 1;
    }
  }
  const previous = state.snapshots;
  state.snapshots = [...byMonth.values()].map(normalizeSnapshot);
  if (!persist()) { state.snapshots = previous; return; }
  state.selectedId = state.snapshots.find(snapshot => snapshot.month === selectedMonth)?.id || sortedSnapshots().at(-1)?.id || null;
  cloudImportDialog.close();
  state.cloudPreview = null;
  render();
  showToast(`导入完成：新增 ${preview.additions.length} 期${replaced ? `，覆盖 ${replaced} 期` : ""}${kept ? `，保留本机冲突 ${kept} 期` : ""}`);
}


export function clearLocalData() {
  if (state.cloudBusy) return;
  const count = state.snapshots.length;
  if (!count) { showToast("本地已经是空的"); return; }
  if (!window.confirm(`确定清空浏览器本地全部 ${count} 期快照数据吗？\n\n云端 Supabase 中的数据会保留。`)) return;
  state.snapshots = [];
  state.selectedId = null;
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* 忽略 */ }
  showToast("本地数据已清空");
  render();
}

export function triggerCloudLogin() {
  const sb = ensureSupabase();
  if (!sb) { showToast("云端初始化失败，请刷新页面重试", true); return; }
  const loginDialog = $("#cloud-login-dialog");
  const emailInput = $("#cloud-login-email");
  const errorBox = $("#cloud-login-error");
  errorBox.classList.remove("show");
  emailInput.value = localStorage.getItem("heng-last-email") || "";
  $("#cloud-login-password").value = "";
  if (emailInput.value) $("#cloud-login-password").focus();
  else emailInput.focus();
  if (!loginDialog.open) loginDialog.showModal();
}

export async function submitCloudLogin(event) {
  event.preventDefault();
  const sb = ensureSupabase();
  const email = $("#cloud-login-email").value.trim();
  const password = $("#cloud-login-password").value;
  const errorBox = $("#cloud-login-error");
  const submitBtn = $("#submit-cloud-login");

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showLoginError("邮箱格式不正确"); return; }
  if (!password) { showLoginError("请输入密码"); return; }

  errorBox.classList.remove("show");
  submitBtn.disabled = true;
  submitBtn.innerHTML = "登录中…";
  state.cloudBusy = true;
  renderCloud();
  try {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    refs.supabaseSession = data.session;
    state.cloud.connected = true;
    state.cloud.userName = data.user?.email?.split("@")[0] || "Supabase 用户";
    localStorage.setItem("heng-last-email", email);
    $("#cloud-login-dialog").close();
    showToast(`已登录：${email}`);
  } catch (error) {
    if (error.message?.includes("Invalid login credentials")) {
      showLoginError("邮箱或密码错误");
    } else if (error.message?.includes("Email not confirmed")) {
      showLoginError("邮箱未验证，请点下方免密登录");
    } else {
      showLoginError(error.message || "登录失败");
    }
  } finally {
    state.cloudBusy = false;
    submitBtn.disabled = false;
    submitBtn.innerHTML = '<svg class="icon"><use href="#i-check"/></svg>登录';
    renderCloud();
  }
}

export async function sendMagicLink() {
  const sb = ensureSupabase();
  const email = $("#cloud-login-email").value.trim();
  const errorBox = $("#cloud-login-error");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showLoginError("请先输入正确的邮箱"); return; }
  errorBox.classList.remove("show");
  state.cloudBusy = true;
  renderCloud();
  try {
    const { error } = await sb.auth.signInWithOtp({ email });
    if (error) throw error;
    $("#cloud-login-dialog").close();
    showToast(`登录链接已发送到 ${email}`);
  } catch (error) {
    if (error.message?.includes("rate limit") || error.message?.includes("429")) {
      showLoginError("邮件发送配额已用满，请改用密码登录");
    } else {
      showLoginError(`发送失败：${error.message}`);
    }
  } finally {
    state.cloudBusy = false;
    renderCloud();
  }
}

export function showLoginError(msg) {
  const box = $("#cloud-login-error");
  box.textContent = msg;
  box.classList.add("show");
}

export async function initializeCloud() {
  // 等待一帧让 CDN 脚本 + config 注入完全就绪
  await new Promise(r => requestAnimationFrame(() => r()));
  const sb = ensureSupabase();
  if (sb) {
    sb.auth.onAuthStateChange((event, session) => {
      refs.supabaseSession = session;
      if (session) {
        state.cloud.connected = true;
        state.cloud.userName = session.user?.email?.split("@")[0] || "Supabase 用户";
        if (event === "SIGNED_IN") {
          // 登录成功后，先静默拉云端数据，再静默推本地数据；不阻塞 UI
          setTimeout(async () => {
            try { await pullFromCloud(true); } catch {}
            try { await saveToCloud(true); } catch {}
          }, 400);
        }
      } else {
        state.cloud.connected = false;
        state.cloud.userName = null;
      }
      renderCloud();
    });
    // 恢复已有 session
    const { data: { session } } = await sb.auth.getSession();
    if (session) refs.supabaseSession = session;
  }
  await loadCloudStatus();
}

