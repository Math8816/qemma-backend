-- ============================================================
--  012_analytics_visits.sql
--  Daily aggregate of sidebar screen usage.
--  Store screens carry tenant_id; owner screens carry organization_id.
--  Exactly one row per scope + screen + day.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.analytics_visits (
  id SERIAL PRIMARY KEY,
  tenant_id VARCHAR(64),
  organization_id VARCHAR(64),
  screen_key VARCHAR(100) NOT NULL,
  day_date DATE NOT NULL DEFAULT CURRENT_DATE,
  open_count INTEGER NOT NULL DEFAULT 1,
  total_seconds INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT analytics_visits_scope_check
    CHECK (tenant_id IS NOT NULL OR organization_id IS NOT NULL),
  CONSTRAINT analytics_visits_scope_screen_day_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, organization_id, screen_key, day_date)
);

CREATE INDEX IF NOT EXISTS idx_analytics_visits_date
  ON public.analytics_visits (day_date DESC);

COMMIT;
