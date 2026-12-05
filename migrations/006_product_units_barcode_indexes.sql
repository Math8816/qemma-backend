-- ═══════════════════════════════════════════════════════════
--  006_product_units_barcode_indexes.sql
--  باركود الوحدات: عمود + فهرس فريد لكل محل + فهرس بحث
--  ✅ idempotent (IF NOT EXISTS)
-- ═══════════════════════════════════════════════════════════

BEGIN;

-- 1) العمود
ALTER TABLE public.product_units
  ADD COLUMN IF NOT EXISTS barcode text;

-- 2) فريد لكل محل (يمنع تكرار الكود عالميًا)
CREATE UNIQUE INDEX IF NOT EXISTS product_units_tenant_barcode_key
  ON public.product_units (tenant_id, barcode)
  WHERE barcode IS NOT NULL;

-- 3) فهرس للبحث السريع عند المسح
CREATE INDEX IF NOT EXISTS product_units_barcode_idx
  ON public.product_units (barcode);

COMMIT;
