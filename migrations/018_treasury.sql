-- ═══════════════════════════════════════════════════════════════
--  018_treasury.sql
--  🏦 الخزينة — صناديق + سندات قبض/صرف (MVP)
--  Idempotent — آمن لإعادة التشغيل
--
--  ملاحظة: المشروع يستخدم public.users (لا يوجد auth.users)
--  فتم تعديل مفاتيح created_by لتشير إلى public.users.
-- ═══════════════════════════════════════════════════════════════

BEGIN;

-- ───────────────────────────────────────────────
-- 1) صناديق الخزينة
-- ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.treasury_accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name             text NOT NULL,
  type             text NOT NULL DEFAULT 'cash'
                     CHECK (type IN ('cash', 'bank', 'wallet')),
  opening_balance  numeric(14,3) NOT NULL DEFAULT 0,
  current_balance  numeric(14,3) NOT NULL DEFAULT 0,
  min_balance      numeric(14,3) NOT NULL DEFAULT 0,
  is_active        boolean NOT NULL DEFAULT true,
  notes            text,
  created_by       uuid REFERENCES public.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_treasury_accounts_tenant
  ON public.treasury_accounts (tenant_id, is_active);

-- ───────────────────────────────────────────────
-- 2) حركات الخزينة (قبض/صرف)
-- ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.treasury_transactions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  account_id    uuid NOT NULL REFERENCES public.treasury_accounts(id) ON DELETE RESTRICT,
  voucher_no    text NOT NULL,
  type          text NOT NULL CHECK (type IN ('receipt', 'payment')),
  amount        numeric(14,3) NOT NULL CHECK (amount > 0),
  method        text NOT NULL DEFAULT 'cash'
                  CHECK (method IN ('cash', 'card', 'transfer', 'cheque')),
  party_type    text CHECK (party_type IN ('customer', 'supplier', 'employee', 'other')),
  party_id      uuid,
  party_name    text,
  reference     text,
  description   text,
  txn_date      date NOT NULL DEFAULT CURRENT_DATE,
  status        text NOT NULL DEFAULT 'posted'
                  CHECK (status IN ('posted', 'void')),
  void_reason   text,
  created_by    uuid REFERENCES public.users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_treasury_txn_tenant_date
  ON public.treasury_transactions (tenant_id, txn_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_treasury_txn_account
  ON public.treasury_transactions (account_id, txn_date DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_voucher
  ON public.treasury_transactions (tenant_id, type, voucher_no);

-- ───────────────────────────────────────────────
-- 3) تحديث updated_at
-- ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.treasury_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_treasury_accounts_touch ON public.treasury_accounts;
CREATE TRIGGER trg_treasury_accounts_touch
  BEFORE UPDATE ON public.treasury_accounts
  FOR EACH ROW EXECUTE FUNCTION public.treasury_touch_updated_at();

-- ───────────────────────────────────────────────
-- 4) RLS — عزل حسب المنشأة
-- ───────────────────────────────────────────────
ALTER TABLE public.treasury_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.treasury_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS treasury_accounts_tenant_all ON public.treasury_accounts;
CREATE POLICY treasury_accounts_tenant_all ON public.treasury_accounts
  FOR ALL
  USING (tenant_id = public.user_tenant_id())
  WITH CHECK (tenant_id = public.user_tenant_id());

DROP POLICY IF EXISTS treasury_transactions_tenant_all ON public.treasury_transactions;
CREATE POLICY treasury_transactions_tenant_all ON public.treasury_transactions
  FOR ALL
  USING (tenant_id = public.user_tenant_id())
  WITH CHECK (tenant_id = public.user_tenant_id());

COMMIT;
