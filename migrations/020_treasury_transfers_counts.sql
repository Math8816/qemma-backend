-- ═══════════════════════════════════════════════════════════════
--  020_treasury_transfers_counts.sql
--  🔁 التحويلات بين الصناديق + 📋 الجرد والتسوية
--  ملاحظة: created_by/counted_by → public.users
-- ═══════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.treasury_transfers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  from_account_id uuid NOT NULL REFERENCES public.treasury_accounts(id) ON DELETE RESTRICT,
  to_account_id   uuid NOT NULL REFERENCES public.treasury_accounts(id) ON DELETE RESTRICT,
  amount          numeric(14,3) NOT NULL CHECK (amount > 0),
  note            text,
  created_by      uuid REFERENCES public.users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (from_account_id <> to_account_id)
);

CREATE INDEX IF NOT EXISTS idx_treasury_transfers_tenant
  ON public.treasury_transfers (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.cash_counts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  account_id     uuid NOT NULL REFERENCES public.treasury_accounts(id) ON DELETE RESTRICT,
  book_balance   numeric(14,3) NOT NULL,
  actual_balance numeric(14,3) NOT NULL,
  difference     numeric(14,3) NOT NULL,
  reason         text,
  counted_by     uuid REFERENCES public.users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cash_counts_tenant
  ON public.cash_counts (tenant_id, created_at DESC);

ALTER TABLE public.treasury_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_counts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS treasury_transfers_tenant_all ON public.treasury_transfers;
CREATE POLICY treasury_transfers_tenant_all ON public.treasury_transfers
  FOR ALL USING (tenant_id = public.user_tenant_id())
  WITH CHECK (tenant_id = public.user_tenant_id());

DROP POLICY IF EXISTS cash_counts_tenant_all ON public.cash_counts;
CREATE POLICY cash_counts_tenant_all ON public.cash_counts
  FOR ALL USING (tenant_id = public.user_tenant_id())
  WITH CHECK (tenant_id = public.user_tenant_id());

COMMIT;
