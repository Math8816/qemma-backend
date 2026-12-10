-- ═══════════════════════════════════════════════════════════════
--  021_treasury_shifts.sql
--  🕒 ورديات الخزينة (فتح/إغلاق)
--  ملاحظة: user_id → public.users
-- ═══════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.cash_shifts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL REFERENCES public.treasury_accounts(id) ON DELETE RESTRICT,
  user_id         uuid REFERENCES public.users(id),
  opening_balance numeric(14,3) NOT NULL DEFAULT 0,
  expected_balance numeric(14,3),
  actual_balance  numeric(14,3),
  difference      numeric(14,3),
  reason          text,
  status          text NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'closed')),
  opened_at       timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);

CREATE INDEX IF NOT EXISTS idx_cash_shifts_tenant
  ON public.cash_shifts (tenant_id, opened_at DESC);

-- وردية مفتوحة واحدة لكل صندوق
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_shift_open_account
  ON public.cash_shifts (tenant_id, account_id)
  WHERE status = 'open';

ALTER TABLE public.cash_shifts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cash_shifts_tenant_all ON public.cash_shifts;
CREATE POLICY cash_shifts_tenant_all ON public.cash_shifts
  FOR ALL USING (tenant_id = public.user_tenant_id())
  WITH CHECK (tenant_id = public.user_tenant_id());

COMMIT;
