-- ============================================================
--  015_organization_contact_fields.sql
--  Add contact fields to organizations so admin/organizations
--  can store and edit the same phone/address data as stores.
-- ============================================================

BEGIN;

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS phone text;

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS address text;

COMMIT;
