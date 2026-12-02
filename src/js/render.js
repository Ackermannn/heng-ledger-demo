import { refs, state, $, $$, CATEGORIES, METRICS, escapeHTML, sortedSnapshots, selectedSnapshot, totals, money, signedMoney, monthLabel, shortMonth } from './core.js';

export function render() {
  const snapshots = sortedSnapshots();
  if (!snapshots.some(snapshot => snapshot.id === state.selectedId)) state.selectedId = snapshots.at(-1)?.id || null;
  const current = selectedSnapshot();
  renderPeriod(snapshots, current);
  renderHistory(snapshots);
  $("#empty-state").hidden = Boolean(current);
  $("#snapshot-content").hidden = !current;
  $("#edit-selected").disabled = !current;
  $("#print-button").disabled = !current;
  renderCloud();
  if (!current) return;
  renderSummary(snapshots, current);
  renderChart(snapshots);
  renderAllocation(current);
  renderBalanceSheet(current);
  renderLiquidity(current);
}



export function renderPeriod(snapshots, current) {
  const display = $("#period-display");
  $("#period-label").textContent = current ? monthLabel(current.month) : "尚未建立快照";
  display.disabled = !current;
  const index = snapshots.findIndex(snapshot => snapshot.id === state.selectedId);
  $("#previous-snapshot").disabled = index <= 0;
  $("#next-snapshot").disabled = index < 0 || index >= snapshots.length - 1;
  if (!current) closePeriodPopover();
  else if (refs.periodPopoverOpen) renderPeriodCalendar(refs.periodPopoverYear);
}


export function positionPeriodPopover() {
  const popover = $("#period-popover");
  const anchor = $("#period-display");
  const rect = anchor.getBoundingClientRect();
  const width = popover.offsetWidth || 260;
  const height = popover.offsetHeight || 280;
  let left = rect.left;
  let top = rect.bottom + 8;
  if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

export function openPeriodPopover() {
  const current = selectedSnapshot();
  if (!current) return;
  refs.periodPopoverYear = Number(current.month.slice(0, 4));
  renderPeriodCalendar(refs.periodPopoverYear);
  const popover = $("#period-popover");
  if (popover.parentElement !== document.body) document.body.appendChild(popover);
  popover.hidden = false;
  $("#period-display").setAttribute("aria-expanded", "true");
  positionPeriodPopover();
  refs.periodPopoverOpen = true;
}
export function closePeriodPopover() {
  $("#period-popover").hidden = true;
  $("#period-display").setAttribute("aria-expanded", "false");
  refs.periodPopoverOpen = false;
}
export function togglePeriodPopover() { refs.periodPopoverOpen ? closePeriodPopover() : openPeriodPopover(); }

export function renderPeriodCalendar(year) {
  const snapshots = sortedSnapshots();
  const byMonth = new Map(snapshots.map(s => [s.month, s]));
  const current = selectedSnapshot();
  $("#period-year-label").textContent = `${year} 年`;
  const currentMonthKey = current ? current.month.slice(0, 7) : null;
  const cells = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, "0")}`;
    const snap = byMonth.get(key);
    const isCurrent = currentMonthKey === key;
    cells.push(`<button type="button" class="period-calendar-month" data-month="${key}" data-has-snapshot="${snap ? "true" : "false"}" data-current="${isCurrent ? "true" : "false"}" ${snap ? "" : "disabled"}><span class="period-calendar-month-name">${m} 月</span><span class="period-calendar-month-dot" aria-hidden="true"></span></button>`);
  }
  const grid = $("#period-calendar-grid");
  grid.innerHTML = cells.join("");
  grid.querySelectorAll(".period-calendar-month").forEach(cell => {
    cell.addEventListener("click", () => {
      const key = cell.dataset.month;
      const snap = byMonth.get(key);
      if (!snap) return;
      state.selectedId = snap.id;
      closePeriodPopover();
      render();
    });
  });
}

export function renderSummary(snapshots, current) {
  const currentTotals = totals(current);
  const index = snapshots.findIndex(snapshot => snapshot.id === current.id);
  const previous = index > 0 ? snapshots[index - 1] : null;
  const previousNet = previous ? totals(previous).net : null;
  const change = previous ? currentTotals.net - previousNet : null;
  const ratio = currentTotals.assets > 0 ? currentTotals.liabilities / currentTotals.assets * 100 : null;

  $("#net-worth").textContent = money(currentTotals.net);
  $("#net-worth").classList.toggle("negative", currentTotals.net < 0);
  $("#total-assets").textContent = money(currentTotals.assets);
  $("#total-liabilities").textContent = money(currentTotals.liabilities);
  $("#asset-count").textContent = `${current.assets.length} 个资产账户 · ${CATEGORIES.asset.filter(category => current.assets.some(item => item.category === category.id)).length} 个分类`;
  $("#liability-ratio").textContent = ratio === null ? "本期暂无资产基数" : `资产负债率 ${ratio.toFixed(1)}%`;
  $("#net-change").textContent = signedMoney(change);
  $("#net-change").className = `metric-value ${change > 0 ? "change-up" : change < 0 ? "change-down" : ""}`;
  if (!previous) {
    $("#net-change-percent").textContent = "首期快照将作为趋势起点";
  } else {
    const percent = previousNet !== 0 ? change / Math.abs(previousNet) * 100 : null;
    $("#net-change-percent").textContent = `较 ${monthLabel(previous.month)}${percent === null ? "" : ` · ${change >= 0 ? "+" : ""}${percent.toFixed(1)}%`}`;
  }
  $("#equation-assets").textContent = money(currentTotals.assets);
  $("#equation-liabilities").textContent = money(currentTotals.liabilities);
  $("#equation-net").textContent = money(currentTotals.net);
  $("#balance-date").textContent = `${monthLabel(current.month)}末快照 · 更新于 ${new Date(current.updatedAt).toLocaleDateString("zh-CN")}`;
}

export function applyRange(snapshots, range) {
  if (range === "all") return snapshots;
  const n = parseInt(range, 10);
  return snapshots.slice(-n);
}

export function selectedMetrics() {
  return state.metric === "all" ? ["net", "assets", "liabilities"] : [state.metric];
}

export function renderChart(snapshots) {
  const container = $("#trend-chart");
  const all = applyRange(snapshots, state.range);
  const metrics = selectedMetrics();
  $$('.segmented[aria-label="趋势指标"] .segment-button').forEach(button => {
    const m = button.dataset.metric;
    button.classList.toggle("active", state.metric === m);
  });
  $$('.segmented[aria-label="时间范围"] .segment-button').forEach(button => {
    button.classList.toggle("active", state.range === button.dataset.range);
  });
  const metricLabel = metrics.map(m => METRICS[m].label).join(" / ");
  const rangeLabel = state.range === "all" ? "全部" : `近 ${state.range} 期`;
  $("#chart-subtitle").textContent = `${metricLabel} · ${rangeLabel} · 点击节点可切换账期`;
  if (!all.length) { container.innerHTML = ""; return; }

  const width = 900, height = 280;
  const margin = { top: 24, right: 26, bottom: 42, left: 92 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;

  const series = metrics.map(metric => {
    const points = all.map(snapshot => ({
      month: snapshot.month,
      id: snapshot.id,
      value: totals(snapshot)[metric],
      metric,
      color: METRICS[metric].color,
      label: METRICS[metric].label
    }));
    return { metric, label: METRICS[metric].label, color: METRICS[metric].color, points };
  });

  const allValues = [];
  series.forEach(s => s.points.forEach(p => allValues.push(p.value)));
  allValues.push(0);
  let min = Math.min(...allValues), max = Math.max(...allValues);
  const spread = max - min || Math.max(Math.abs(max), 1) * .2;
  if (min < 0) min -= spread * .15; else min = 0;
  max += spread * .18;
  if (max === min) max = min + 1;
  const x = index => all.length === 1 ? margin.left + plotWidth / 2 : margin.left + index / (all.length - 1) * plotWidth;
  const y = value => margin.top + (max - value) / (max - min) * plotHeight;

  series.forEach(s => {
    s.points = s.points.map((p, index) => ({ ...p, x: x(index), y: y(p.value) }));
    s.path = s.points.map((p, index) => `${index ? "L" : "M"}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
  });

  const zeroY = y(Math.max(min, Math.min(max, 0)));
  const ticks = Array.from({ length: 5 }, (_, index) => max - (max - min) * index / 4);
  const labelStep = Math.max(1, Math.ceil(all.length / 7));
  const grid = ticks.map(tick => `<line class="chart-grid" x1="${margin.left}" x2="${width - margin.right}" y1="${y(tick)}" y2="${y(tick)}"/><text class="chart-axis-label" x="${margin.left - 12}" y="${y(tick) + 4}" text-anchor="end">${compactAxis(tick)}</text>`).join("");
  const labels = all.map((item, index) => (index % labelStep === 0 || index === all.length - 1) ? `<text class="chart-axis-label" x="${x(index)}" y="${height - 12}" text-anchor="middle">${shortMonth(item.month)}</text>` : "").join("");

  const defs = metrics.length === 1
    ? `<defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${series[0].color}" stop-opacity=".2"/><stop offset="100%" stop-color="${series[0].color}" stop-opacity="0"/></linearGradient></defs>`
    : "";

  const areaLayer = metrics.length === 1
    ? `<path class="chart-area" d="${series[0].path} L${series[0].points.at(-1).x},${zeroY} L${series[0].points[0].x},${zeroY} Z"/>`
    : "";

  const legend = metrics.length > 1
    ? `<g class="chart-legend" transform="translate(${margin.left}, ${margin.top - 14})">${series.map((s, i) => `<rect x="${i * 110}" y="0" width="10" height="10" rx="3" fill="${s.color}"/><text x="${i * 110 + 15}" y="9" class="chart-axis-label">${s.label}</text>`).join("")}</g>`
    : "";

  const linesAndNodes = series.map(s => {
    const nodes = s.points.map(p => `<g class="chart-node" data-id="${escapeHTML(p.id)}" style="cursor:pointer"><circle cx="${p.x}" cy="${p.y}" r="14" fill="transparent"/><circle class="chart-point" cx="${p.x}" cy="${p.y}" r="5" style="stroke:${s.color}"><title>${monthLabel(p.month)} · ${s.label} ${money(p.value)}</title></circle></g>`).join("");
    return `<path class="chart-line" style="stroke:${s.color}" d="${s.path}"/>${nodes}`;
  }).join("");

  const aria = metrics.length === 1 ? `${series[0].label}历史趋势图` : `${metrics.map(m => METRICS[m].label).join("、")}叠加趋势图`;

  container.innerHTML = `<svg class="trend-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${aria}">
    ${defs}${legend}${grid}<line class="chart-zero" x1="${margin.left}" x2="${width - margin.right}" y1="${zeroY}" y2="${zeroY}"/>
    ${areaLayer}${linesAndNodes}${labels}
  </svg>`;
}

export function compactAxis(value) {
  const absolute = Math.abs(value);
  if (absolute >= 100000000) return `${(value / 100000000).toFixed(1)}亿`;
  if (absolute >= 10000) return `${(value / 10000).toFixed(absolute >= 1000000 ? 0 : 1)}万`;
  return Math.round(value).toLocaleString("zh-CN");
}

export function renderAllocation(current) {
  const container = $("#asset-allocation");
  const groups = CATEGORIES.asset.map(category => ({
    ...category,
    value: current.assets.filter(item => item.category === category.id).reduce((sum, item) => sum + item.amount, 0)
  })).filter(group => group.value > 0);
  const total = groups.reduce((sum, group) => sum + group.value, 0);
  if (!total) { container.innerHTML = '<div class="balance-empty">填写资产余额后，这里会展示构成。</div>'; return; }
  let cursor = 0;
  const stops = groups.map(group => {
    const start = cursor;
    cursor += group.value / total * 100;
    return `${group.color} ${start}% ${cursor}%`;
  }).join(", ");
  container.innerHTML = `<div class="donut-row"><div class="donut" style="background:conic-gradient(${stops})"><div class="donut-center"><strong>${groups.length}</strong><span>资产分类</span></div></div><div class="allocation-total"><span>纳入构成的资产</span><strong>${money(total)}</strong></div></div><div class="legend">${groups.map(group => `<div class="legend-row"><span class="legend-dot" style="background:${group.color}"></span><span class="legend-name">${group.label} · ${(group.value / total * 100).toFixed(1)}%</span><span class="legend-value">${money(group.value)}</span></div>`).join("")}</div>`;
}

export function renderBalanceSheet(current) {
  $("#asset-panel").innerHTML = balancePanelHTML(current, "asset");
  $("#liability-panel").innerHTML = balancePanelHTML(current, "liability");
}

export function balancePanelHTML(snapshot, kind) {
  const isAsset = kind === "asset";
  const items = snapshot[isAsset ? "assets" : "liabilities"];
  const total = totals(snapshot)[isAsset ? "assets" : "liabilities"];
  const groups = CATEGORIES[kind].map(category => ({
    ...category,
    items: items.filter(item => item.category === category.id)
  })).filter(group => group.items.length);
  const body = groups.length ? groups.map(group => {
    const subtotal = group.items.reduce((sum, item) => sum + item.amount, 0);
    return `<div class="balance-group"><div class="balance-group-title"><span>${group.label}</span><strong>${money(subtotal)}</strong></div>${group.items.map(item => `<div class="account-line"><span>${escapeHTML(item.name)}</span><span>${money(item.amount)}</span></div>`).join("")}</div>`;
  }).join("") : `<div class="balance-empty">本期没有记录${isAsset ? "资产" : "负债"}</div>`;
  return `<div class="balance-panel-header"><div class="balance-type"><div class="balance-type-icon"><svg class="icon"><use href="#${isAsset ? "i-wallet" : "i-card"}"/></svg></div><div><h3>${isAsset ? "资产" : "负债"}</h3><span>${isAsset ? "ASSETS" : "LIABILITIES"}</span></div></div><div class="balance-total"><small>${items.length} 个项目</small>${money(total)}</div></div><div class="balance-groups">${body}</div>`;
}

export function renderLiquidity(current) {
  const cash = current.assets.filter(item => item.category === "cash").reduce((sum, item) => sum + item.amount, 0);
  const { debtDue, plannedExpense, monthlyEssential } = current.liquidity;
  const needs = debtDue + plannedExpense;
  const reserve = cash - needs;
  const coverage = monthlyEssential > 0 ? cash / monthlyEssential : null;
  let status = "可覆盖近期需求", tone = "", explanation = "近期资金需求可由现金与活期余额覆盖。";
  if (reserve < 0) {
    status = "存在资金缺口"; tone = "danger"; explanation = "现金与活期不足以覆盖已填写的近期还款和大额支出。";
  } else if (coverage !== null && coverage < 3) {
    status = "应急储备偏紧"; tone = "warning"; explanation = "近期需求可覆盖，但应急资金不足 3 个月必要开支。";
  } else if (coverage !== null && coverage >= 6) {
    status = "储备相对充足"; explanation = "近期需求可覆盖，现金储备达到 6 个月以上必要开支。";
  }
  $("#liquidity-status").innerHTML = `<div class="status-badge ${tone}"><span class="status-dot"></span>${status}</div><div class="liquidity-balance ${reserve < 0 ? "negative" : ""}">${money(reserve)}</div><p class="liquidity-caption">扣除近期还款与已知大额支出后的资金余量</p><p class="liquidity-note">${explanation}<br>此处仅按你填写的数据计算，不包含投资收益或信用额度。</p>`;
  $("#liquidity-metrics").innerHTML = `
    ${liquidityItem("i-wallet", "可动用现金", money(cash), "取本期“现金与活期”账户合计")}
    ${liquidityItem("i-calendar", "近期资金需求", money(needs), `未来还款 ${money(debtDue)}＋大额支出 ${money(plannedExpense)}`)}
    ${liquidityItem("i-shield", "应急覆盖月数", coverage === null ? "待填写开支" : `${coverage.toFixed(1)} 个月`, "可动用现金 ÷ 月均必要开支")}
    ${liquidityItem("i-card", "月均必要开支", money(monthlyEssential), "只需估算，不要求逐笔消费记录")}`;
  const note = $("#snapshot-note");
  note.hidden = !current.note;
  $("span", note).textContent = current.note;
}

export function liquidityItem(icon, label, value, hint) {
  return `<div class="liquidity-item"><div class="liquidity-item-label"><svg class="icon"><use href="#${icon}"/></svg>${label}</div><div class="liquidity-item-value">${value}</div><div class="liquidity-item-hint">${hint}</div></div>`;
}

export function renderHistory(snapshots) {
  const body = $("#history-body");
  $("#history-count").textContent = `共 ${snapshots.length} 期记录${snapshots.length ? ` · ${monthLabel(snapshots[0].month)}至 ${monthLabel(snapshots.at(-1).month)}` : ""}`;
  if (!snapshots.length) {
    body.innerHTML = '<tr><td colspan="7" class="table-empty">还没有历史快照。创建第一期后，净资产趋势会从这里开始。</td></tr>';
    return;
  }
  body.innerHTML = [...snapshots].reverse().map(snapshot => {
    const index = snapshots.findIndex(item => item.id === snapshot.id);
    const currentTotals = totals(snapshot);
    const previous = index > 0 ? snapshots[index - 1] : null;
    const change = previous ? currentTotals.net - totals(previous).net : null;
    return `<tr class="${snapshot.id === state.selectedId ? "selected" : ""}"><td class="month-cell"><button data-action="select" data-id="${escapeHTML(snapshot.id)}">${monthLabel(snapshot.month)}</button></td><td>${money(currentTotals.assets)}</td><td>${money(currentTotals.liabilities)}</td><td class="${currentTotals.net < 0 ? "change-down" : ""}"><strong>${money(currentTotals.net)}</strong></td><td class="note-cell" title="${escapeHTML(snapshot.note)}">${escapeHTML(snapshot.note) || "—"}</td><td class="${change > 0 ? "change-up" : change < 0 ? "change-down" : ""}">${signedMoney(change)}</td><td><div class="row-actions"><button class="row-action" data-action="edit" data-id="${escapeHTML(snapshot.id)}" aria-label="编辑 ${monthLabel(snapshot.month)}"><svg class="icon"><use href="#i-edit"/></svg></button><button class="row-action delete" data-action="delete" data-id="${escapeHTML(snapshot.id)}" aria-label="删除 ${monthLabel(snapshot.month)}"><svg class="icon"><use href="#i-trash"/></svg></button></div></td></tr>`;
  }).join("");
}

// 云端 UI 状态渲染（因 render.js 的 render() 总调度会调用它，放这里避免循环依赖）
export function renderCloud() {
  const cloud = state.cloud;
  const connected = cloud.loaded && cloud.connected && !cloud.loadError;
  $("#cloud-indicator").classList.toggle("connected", connected);
  $("#cloud-connect").disabled = state.cloudBusy || !cloud.loaded || !cloud.configured;
  $("#cloud-connect").hidden = connected;
  $("#cloud-save").hidden = !connected;
  $("#cloud-import").hidden = !connected;
  $("#cloud-logout").hidden = !connected;
  $("#cloud-clear-local").hidden = !state.snapshots.length;
  $("#cloud-save").disabled = state.cloudBusy || !state.snapshots.length;
  $("#cloud-import").disabled = state.cloudBusy;
  $("#cloud-logout").disabled = state.cloudBusy;

  if (!cloud.loaded) {
    $("#cloud-status").textContent = "正在检查云端连接";
    $("#cloud-description").textContent = "本地数据不受影响";
  } else if (cloud.loadError) {
    $("#cloud-status").textContent = "云服务暂时不可用";
    $("#cloud-description").textContent = "仍可使用本地记账与 JSON 备份，请稍后刷新重试";
  } else if (!cloud.configured) {
    $("#cloud-status").textContent = "云端同步未配置";
    $("#cloud-description").textContent = "当前为本地模式；服务端配置 Supabase 后即可登录";
  } else if (!connected) {
    $("#cloud-status").textContent = "登录云端，数据自动同步到 Supabase";
    $("#cloud-description").textContent = "首次登录时会把本机历史数据迁移到云端";
  } else {
    $("#cloud-status").textContent = `已登录云端 · ${cloud.userName || "Supabase 用户"}`;
    $("#cloud-description").textContent = "本机数据保存时自动同步，多设备登录同邮箱即共享";
  }
}
