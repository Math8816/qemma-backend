-- ============================================================
--  008_customer_credit_limit.sql
--  Optional customer credit limit (used as a soft sales warning).
--  Idempotent.
-- ============================================================

BEGIN;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS credit_limit numeric;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'customers_credit_limit_nonnegative'
       AND conrelid = 'public.customers'::regclass
  ) THEN
    ALTER TABLE public.customers
      ADD CONSTRAINT customers_credit_limit_nonnegative
      CHECK (credit_limit IS NULL OR credit_limit >= 0);
  END IF;
END
$$;

COMMIT;
