-- ============================================================
--  009_platform_backups.sql
--  Allow platform-wide backups in the existing backups table.
--  Platform backups use scope_type = 'platform' and a fixed
--  scope_id UUID so they can later move to an external adapter.
-- ============================================================

BEGIN;

ALTER TABLE public.backups
  DROP CONSTRAINT IF EXISTS backups_scope_type_check;

ALTER TABLE public.backups
  ADD CONSTRAINT backups_scope_type_check
  CHECK (scope_type IN ('tenant', 'organization', 'platform'));

COMMIT;
