-- ═══════════════════════════════════════════════════════════
--  030_r2_backup_storage.sql
--  Backup metadata for object-storage (Cloudflare R2 / S3).
--  The backup bytes live in R2; this table keeps the index,
--  scope ownership, sizes, and audit metadata.
--  Idempotent.
-- ═══════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.backups
  ADD COLUMN IF NOT EXISTS storage_backend text NOT NULL DEFAULT 'db',
  ADD COLUMN IF NOT EXISTS storage_bucket text,
  ADD COLUMN IF NOT EXISTS storage_key text;

CREATE INDEX IF NOT EXISTS idx_backups_storage_key
  ON public.backups (storage_backend, storage_key);

CREATE INDEX IF NOT EXISTS idx_backups_scope_created
  ON public.backups (scope_type, scope_id, created_at DESC);

COMMIT;
