-- ═══════════════════════════════════════════════════════════════
--  019_treasury_sources.sql
--  🔗 ربط حركات الخزينة بمصدرها (فواتير/مرتجعات/مصروفات)
--  يمنع التكرار (Idempotency) ويسمح بالتتبع والعكس لاحقًا
-- ═══════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.treasury_transactions
  ADD COLUMN IF NOT EXISTS source_type text,
  ADD COLUMN IF NOT EXISTS source_id   uuid,
  ADD COLUMN IF NOT EXISTS source_key  text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_source
  ON public.treasury_transactions (tenant_id, source_type, source_id, source_key)
  WHERE source_type IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_treasury_source
  ON public.treasury_transactions (source_type, source_id);

COMMIT;
