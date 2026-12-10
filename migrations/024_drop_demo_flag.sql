-- ═══════════════════════════════════════════════════════════════
--  024_drop_demo_flag.sql
--  تراجع عن 022_demo_seed: حذف جدول demo_seeds وعمود tenants.is_demo
--  ⚠️ يحذف تتبّع الزرع بالكامل؛ بيانات المتاجر التجريبية تبقى كما هي.
-- ═══════════════════════════════════════════════════════════════

BEGIN;

DROP TABLE IF EXISTS public.demo_seeds;

ALTER TABLE public.tenants DROP COLUMN IF EXISTS is_demo;

COMMIT;
