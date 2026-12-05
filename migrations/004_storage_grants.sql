-- ═══════════════════════════════════════════════════════════
--  004_storage_grants.sql
--  صلاحيات دور qemma_app على مخطط storage (المرفقات والنسخ)
--  ✅ idempotent — يتخطى المخطط إن لم يكن موجودًا
-- ═══════════════════════════════════════════════════════════

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'storage') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA storage TO qemma_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA storage TO qemma_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA storage TO qemma_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA storage GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO qemma_app';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA auth TO qemma_app';
  END IF;
END
$$;

COMMIT;
