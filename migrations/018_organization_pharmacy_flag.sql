-- ============================================================
--  018_organization_pharmacy_flag.sql
--  Chain-level pharmacy activation.
--  - Pharmacy chains enable the module once on the organization.
--  - Independent pharmacies use tenants.pharmacy_enabled.
-- ============================================================

BEGIN;

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS pharmacy_enabled boolean NOT NULL DEFAULT false;

COMMIT;
