-- ═══════════════════════════════════════════════════════════════
--  010_settings_schema_ensure.sql
--  يضمن جداول/أعمدة الإعدادات + مفاتيح فريدة تمنع التكرار
--  ✅ آمن للتشغيل المتكرر
-- ═══════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.settings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid,
  key         text NOT NULL,
  value       jsonb,
  description text,
  category    text,
  created_at  timestamptz NOT NULL DEFAULT NOW(),
  updated_at  timestamptz NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='tenant_id') THEN
    ALTER TABLE public.settings ADD COLUMN tenant_id uuid;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='key') THEN
    ALTER TABLE public.settings ADD COLUMN key text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='value') THEN
    ALTER TABLE public.settings ADD COLUMN value jsonb;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='description') THEN
    ALTER TABLE public.settings ADD COLUMN description text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='category') THEN
    ALTER TABLE public.settings ADD COLUMN category text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='created_at') THEN
    ALTER TABLE public.settings ADD COLUMN created_at timestamptz NOT NULL DEFAULT NOW();
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='settings' AND column_name='updated_at') THEN
    ALTER TABLE public.settings ADD COLUMN updated_at timestamptz NOT NULL DEFAULT NOW();
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS settings_tenant_key_key
  ON public.settings (tenant_id, key);

CREATE TABLE IF NOT EXISTS public.admin_settings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text NOT NULL,
  value       text,
  created_at  timestamptz NOT NULL DEFAULT NOW(),
  updated_at  timestamptz NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='admin_settings' AND column_name='key') THEN
    ALTER TABLE public.admin_settings ADD COLUMN key text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='admin_settings' AND column_name='value') THEN
    ALTER TABLE public.admin_settings ADD COLUMN value text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='admin_settings' AND column_name='created_at') THEN
    ALTER TABLE public.admin_settings ADD COLUMN created_at timestamptz NOT NULL DEFAULT NOW();
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='admin_settings' AND column_name='updated_at') THEN
    ALTER TABLE public.admin_settings ADD COLUMN updated_at timestamptz NOT NULL DEFAULT NOW();
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS admin_settings_key_key
  ON public.admin_settings (key);

COMMIT;
