// Supabase 服务端数据层：零依赖，原生 fetch 直连 PostgREST + Auth API
// 所有调用都用 service_role key，不走前端 anon key
// 关于 Supabase REST API：https://supabase.com/docs/guides/api

const API_AUTH_ERRORS = new Set([401, 403]);

export class SupabaseClient {
  constructor(url, serviceRoleKey) {
    if (!url || !serviceRoleKey) throw new Error("缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY");
    this.url = url.replace(/\/$/, "");
    this.key = serviceRoleKey;
  }

  async request(path, options = {}) {
    const headers = {
      apikey: this.key,
      Authorization: `Bearer ${this.key}`,
      ...(options.headers || {})
    };
    const init = {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    };
    const resp = await fetch(`${this.url}${path}`, init);
    let data = null;
    const text = await resp.text();
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!resp.ok) {
      const msg = (data && (data.message || data.msg)) || `HTTP ${resp.status}`;
      const err = new Error(msg);
      err.status = resp.status;
      err.body = data;
      throw err;
    }
    return data;
  }

  /** 从 Bearer token 解析用户身份 */
  async getUserFromToken(accessToken) {
    if (!accessToken) return null;
    try {
      const resp = await fetch(`${this.url}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: this.key
        }
      });
      if (!resp.ok) return null;
      const user = await resp.json();
      if (!user?.id) return null;
      return user;
    } catch { return null; }
  }

  /** 列出当前用户全部快照（含 assets/liabilities 内联） */
  async listSnapshots(userId) {
    const snapshots = await this.request(`/rest/v1/snapshots?select=*&user_id=eq.${encodeURIComponent(userId)}&order=period.asc`);
    if (!snapshots?.length) return [];
    const ids = snapshots.map(s => s.id).join(",");
    const [assets, liabilities] = await Promise.all([
      this.request(`/rest/v1/assets?select=*&snapshot_id=in.(${ids})`),
      this.request(`/rest/v1/liabilities?select=*&snapshot_id=in.(${ids})`)
    ]);
    const assetsMap = new Map();
    const liabilitiesMap = new Map();
    for (const a of assets || []) {
      if (!assetsMap.has(a.snapshot_id)) assetsMap.set(a.snapshot_id, []);
      assetsMap.get(a.snapshot_id).push(a);
    }
    for (const l of liabilities || []) {
      if (!liabilitiesMap.has(l.snapshot_id)) liabilitiesMap.set(l.snapshot_id, []);
      liabilitiesMap.get(l.snapshot_id).push(l);
    }
    return snapshots.map(s => ({
      id: s.id,
      month: s.period,
      note: s.note || "",
      liquidity: {
        debtDue: Number(s.debt_due || 0),
        plannedExpense: Number(s.planned_expense || 0),
        monthlyEssential: Number(s.monthly_essential || 0)
      },
      assets: (assetsMap.get(s.id) || []).map(a => ({ id: a.id, name: a.name, category: a.category, amount: Number(a.amount || 0) })),
      liabilities: (liabilitiesMap.get(s.id) || []).map(l => ({ id: l.id, name: l.name, category: l.category, amount: Number(l.amount || 0) })),
      updatedAt: s.updated_at,
      createdAt: s.created_at
    }));
  }

  /** 保存单个快照（调 save_snapshot RPC 事务） */
  async saveSnapshot(userId, snapshot) {
    const input = {
      p_user_id: userId,
      p_period: snapshot.month,
      p_note: snapshot.note || "",
      p_debt_due: Number(snapshot.liquidity?.debtDue || 0),
      p_planned_expense: Number(snapshot.liquidity?.plannedExpense || 0),
      p_monthly_essential: Number(snapshot.liquidity?.monthlyEssential || 0),
      p_assets: (snapshot.assets || []).map(a => ({ name: a.name, category: a.category, amount: Number(a.amount || 0) })),
      p_liabilities: (snapshot.liabilities || []).map(l => ({ name: l.name, category: l.category, amount: Number(l.amount || 0) }))
    };
    const result = await this.request("/rest/v1/rpc/save_snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "return=representation" },
      body: input
    });
    return result; // 返回 uuid
  }

  /** 批量导入 */
  async importBulk(userId, snapshots, { onProgress } = {}) {
    let succeeded = 0;
    let failed = 0;
    for (let i = 0; i < snapshots.length; i += 1) {
      try {
        await this.saveSnapshot(userId, snapshots[i]);
        succeeded += 1;
      } catch (error) {
        failed += 1;
        console.warn(`[seed] 第 ${i + 1} 期 (${snapshots[i].month}) 失败:`, error.message);
      }
      if (onProgress) onProgress(i + 1, snapshots.length);
    }
    return { succeeded, failed };
  }
}
