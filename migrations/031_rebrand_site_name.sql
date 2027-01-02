-- ═══════════════════════════════════════════════════════════
--  031_rebrand_site_name.sql
--  Update the persisted platform display name from the old brand
--  to Stokzi. Tenant store names remain untouched.
--  Idempotent.
-- ═══════════════════════════════════════════════════════════

BEGIN;

UPDATE public.admin_settings
   SET value = 'Stokzi',
       updated_at = NOW()
 WHERE key = 'siteName'
   AND value IN ('منصة القمة', 'Qemma', 'Qemma Platform');

COMMIT;
