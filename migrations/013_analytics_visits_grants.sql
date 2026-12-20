-- ============================================================
--  013_analytics_visits_grants.sql
--  analytics_visits is read by the store backup path through the
--  limited app role, and cleaned by tenant/organization deletion.
--  The API writes and admin reads use the privileged service role.
-- ============================================================

BEGIN;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.analytics_visits
  TO qemma_app;

GRANT USAGE, SELECT
  ON SEQUENCE public.analytics_visits_id_seq
  TO qemma_app;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.analytics_visits
  TO service_role;

GRANT USAGE, SELECT
  ON SEQUENCE public.analytics_visits_id_seq
  TO service_role;

COMMIT;
