-- ============================================================
--  009_backup_scope_platform.sql
--  السماح بنطاق "platform" في backups.scope_type (idempotent)
-- ============================================================

BEGIN;

ALTER TABLE public.backups
  DROP CONSTRAINT IF EXISTS backups_scope_type_check;

ALTER TABLE public.backups
  ADD CONSTRAINT backups_scope_type_check
  CHECK (scope_type IN ('tenant', 'organization', 'platform'));

COMMIT;
