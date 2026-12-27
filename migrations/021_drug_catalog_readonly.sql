-- ============================================================
--  021_drug_catalog_readonly.sql
--  Keep the global reference catalog read-only for app roles.
-- ============================================================

BEGIN;

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['qemma_app', 'authenticated', 'anon', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.drug_catalog FROM %I',
        role_name
      );
      EXECUTE format(
        'GRANT SELECT ON public.drug_catalog TO %I',
        role_name
      );
    END IF;
  END LOOP;
END
$$;

COMMIT;
