-- ================================================================
-- 衡录 Supabase 初始化 SQL
-- 在 Supabase Dashboard → SQL Editor 里整段执行一次
-- ================================================================

-- 自动更新 updated_at 的通用触发器函数
CREATE OR REPLACE FUNCTION trigger_set_timestamp()
RETURNS trigger AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

-- ================================================================
-- 表结构
-- ================================================================

DROP TABLE IF EXISTS liabilities;
DROP TABLE IF EXISTS assets;
DROP TABLE IF EXISTS snapshots;

CREATE TABLE snapshots (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period            text NOT NULL,
  note              text DEFAULT '',
  debt_due          numeric(14,2) DEFAULT 0,
  planned_expense   numeric(14,2) DEFAULT 0,
  monthly_essential numeric(14,2) DEFAULT 0,
  updated_at        timestamptz DEFAULT now(),
  created_at        timestamptz DEFAULT now(),
  UNIQUE (user_id, period),
  CONSTRAINT period_format CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$')
);

CREATE TABLE assets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  category    text,
  amount      numeric(14,2) DEFAULT 0,
  created_at  timestamptz DEFAULT now(),
  updated_at  timestamptz DEFAULT now()
);

CREATE TABLE liabilities (LIKE assets INCLUDING ALL);

-- ================================================================
-- 索引
-- ================================================================
CREATE INDEX idx_snapshots_user_period ON snapshots(user_id, period DESC);
CREATE INDEX idx_assets_snapshot       ON assets(snapshot_id);
CREATE INDEX idx_liabilities_snapshot  ON liabilities(snapshot_id);

-- ================================================================
-- updated_at 自动更新触发器
-- ================================================================
CREATE TRIGGER set_snapshots_timestamp BEFORE UPDATE ON snapshots
  FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
CREATE TRIGGER set_assets_timestamp BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
CREATE TRIGGER set_liabilities_timestamp BEFORE UPDATE ON liabilities
  FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();

-- ================================================================
-- RLS：每个用户只能访问自己的数据
-- ================================================================
ALTER TABLE snapshots   ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets      ENABLE ROW LEVEL SECURITY;
ALTER TABLE liabilities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS snapshots_user_isolation ON snapshots;
CREATE POLICY "snapshots_user_isolation" ON snapshots
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS assets_user_isolation ON assets;
CREATE POLICY "assets_user_isolation" ON assets
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS liabilities_user_isolation ON liabilities;
CREATE POLICY "liabilities_user_isolation" ON liabilities
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- ================================================================
-- save_snapshot：事务写入一个快照 + 完整覆盖其资产/负债
-- supabase.js 的 saveSnapshot() 会调这个
-- ================================================================
CREATE OR REPLACE FUNCTION save_snapshot(
  p_user_id uuid,
  p_period text,
  p_note text DEFAULT '',
  p_debt_due numeric(14,2) DEFAULT 0,
  p_planned_expense numeric(14,2) DEFAULT 0,
  p_monthly_essential numeric(14,2) DEFAULT 0,
  p_assets jsonb DEFAULT '[]'::jsonb,
  p_liabilities jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid AS $$
DECLARE
  v_snapshot_id uuid;
BEGIN
  -- upsert snapshot
  INSERT INTO snapshots (user_id, period, note, debt_due, planned_expense, monthly_essential, updated_at)
  VALUES (p_user_id, p_period, p_note, p_debt_due, p_planned_expense, p_monthly_essential, now())
  ON CONFLICT (user_id, period) DO UPDATE SET
    note = EXCLUDED.note,
    debt_due = EXCLUDED.debt_due,
    planned_expense = EXCLUDED.planned_expense,
    monthly_essential = EXCLUDED.monthly_essential,
    updated_at = now()
  RETURNING id INTO v_snapshot_id;

  -- clear old items
  DELETE FROM assets      WHERE snapshot_id = v_snapshot_id AND user_id = p_user_id;
  DELETE FROM liabilities WHERE snapshot_id = v_snapshot_id AND user_id = p_user_id;

  -- insert assets
  INSERT INTO assets (snapshot_id, user_id, name, category, amount)
  SELECT v_snapshot_id, p_user_id, a->>'name', a->>'category', (a->>'amount')::numeric
  FROM jsonb_array_elements(COALESCE(p_assets, '[]'::jsonb)) AS a;

  -- insert liabilities
  INSERT INTO liabilities (snapshot_id, user_id, name, category, amount)
  SELECT v_snapshot_id, p_user_id, l->>'name', l->>'category', (l->>'amount')::numeric
  FROM jsonb_array_elements(COALESCE(p_liabilities, '[]'::jsonb)) AS l;

  RETURN v_snapshot_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 允许 service_role 调用（SECURITY DEFINER 函数默认只有 owner 能调）
GRANT EXECUTE ON FUNCTION save_snapshot(uuid, text, text, numeric, numeric, numeric, jsonb, jsonb) TO postgres, anon, authenticated;
