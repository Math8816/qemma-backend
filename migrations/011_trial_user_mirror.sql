-- ============================================================
--  011_trial_user_mirror.sql
--  Create one mirror users row for every legacy trial_signups row
--  so FK columns (sales_invoices.employee_id, inventory_log.created_by,
--  treasury_transactions.created_by, ...) accept trial user ids.
--  Authentication continues to use trial_signups.
--  Idempotent; skips duplicates by id or email.
-- ============================================================

BEGIN;

INSERT INTO public.users
  (id, email, full_name, phone, role, tenant_id,
   password_hash, is_active, invite_status)
SELECT
  t.id,
  t.email,
  t.full_name,
  t.phone,
  'trial_store_admin',
  t.tenant_id,
  t.password_hash,
  true,
  'accepted'
FROM public.trial_signups t
WHERE NOT EXISTS (
  SELECT 1
    FROM public.users u
   WHERE u.id = t.id
      OR lower(u.email) = lower(t.email)
)
ON CONFLICT DO NOTHING;

COMMIT;
