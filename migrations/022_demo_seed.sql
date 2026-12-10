-- ═══════════════════════════════════════════════════════════════
--  022_demo_seed.sql
--  🎬 وسم المتجر التجريبي + تتبّع الزرع
--  Idempotent
-- ═══════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_tenants_demo
  ON public.tenants (is_demo) WHERE is_demo;

CREATE TABLE IF NOT EXISTS public.demo_seeds (
  tenant_id  uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  seeded_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  seeded_at  timestamptz NOT NULL DEFAULT now(),
  version    text
);

COMMIT;
