-- ═══════════════════════════════════════════════════════════
--  007_unit_conversion.sql
--  دعم التحويل بين الوحدات (وحدة أساس + معامل)
--  ✅ آمن للتشغيل المتكرر (IF NOT EXISTS)
--  ✅ يعبّئ base_quantity للحركات القديمة حتى لا تتأثر الأرصدة
-- ═══════════════════════════════════════════════════════════

BEGIN;

-- 1) معامل التحويل لكل (منتج × وحدة)
ALTER TABLE public.product_units
  ADD COLUMN IF NOT EXISTS conversion_factor numeric NOT NULL DEFAULT 1;

ALTER TABLE public.product_units
  DROP CONSTRAINT IF EXISTS product_units_conversion_factor_positive;

ALTER TABLE public.product_units
  ADD CONSTRAINT product_units_conversion_factor_positive
  CHECK (conversion_factor > 0);

CREATE INDEX IF NOT EXISTS product_units_factor_idx
  ON public.product_units (product_id, unit_id);

-- 2) سجل الحركات يحمل الوحدة الأصلية + الكمية بالأساس
ALTER TABLE public.inventory_log
  ADD COLUMN IF NOT EXISTS base_quantity numeric,
  ADD COLUMN IF NOT EXISTS conversion_factor numeric;

UPDATE public.inventory_log
   SET conversion_factor = COALESCE(conversion_factor, 1)
 WHERE conversion_factor IS NULL;

-- الحركات القديمة كانت بمعامل 1 ⇒ الكمية بالأساس = الكمية الأصلية
UPDATE public.inventory_log
   SET base_quantity = change_amount
 WHERE base_quantity IS NULL;

-- 3) الوحدة الأساسية: واحدة فقط لكل محل
--    (تحقّقنا: لا يوجد تكرار في القاعدتين قبل التفعيل)
CREATE UNIQUE INDEX IF NOT EXISTS units_one_base_per_tenant
  ON public.units (tenant_id) WHERE is_base;

COMMIT;
