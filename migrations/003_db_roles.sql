-- ═══════════════════════════════════════════════════════════
--  003_db_roles.sql
--  إنشاء دور تطبيق محدود الصلاحيات (بدون superuser / bypassrls)
--  الهدف: تمكين الانتقال التدريجي بعيدًا عن الاتصال المالك للقاعدة
--  ✅ idempotent (يمكن تشغيله أكثر من مرة)
-- ═══════════════════════════════════════════════════════════

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app') THEN
    CREATE ROLE qemma_app NOLOGIN;
  END IF;
END
$$;

-- ─── صلاحيات المخطط والبيانات (بدون ملكية ولا تجاوز RLS) ───
GRANT USAGE ON SCHEMA public TO qemma_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO qemma_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO qemma_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO qemma_app;

-- الجداول/التسلسلات المستقبلية
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO qemma_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO qemma_app;

-- ─── السماح بالدخول كدور authenticated لتفعيل سياسات RLS ───
GRANT authenticated TO qemma_app;

-- ─── CONNECT على القاعدة الحالية ───
DO $$
DECLARE
  db_name text := current_database();
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO qemma_app', db_name);
END
$$;

COMMIT;
