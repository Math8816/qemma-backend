-- ============================================================
--  016_drop_tenant_subdomain.sql
--  Remove the obsolete tenants.subdomain column.
--  NOTE: no subdomains feature remains in the backend; removed to avoid drift.
-- ============================================================

BEGIN;

ALTER TABLE public.tenants
  DROP COLUMN IF EXISTS subdomain;

COMMIT;
