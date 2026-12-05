-- ═══════════════════════════════════════════════════════════
--  008_stock_base_unit_only.sql
--  تفعيل نموذج «المخزون بوحدة الأساس فقط»
--  ⚠️ بيانات تجريبية — الترحيل يعيد بناء الأرصدة من الكميات الحالية
--  ✅ idempotent نسبيًا (يعيد الحساب من product_units)
-- ═══════════════════════════════════════════════════════════

BEGIN;

-- 0) إزالة تكرار (tenant × product × unit) قبل أي تجميع
WITH agg AS (
  SELECT tenant_id, product_id, unit_id,
         (array_agg(id ORDER BY created_at, id))[1] AS keep_id,
         SUM(quantity) AS qty
    FROM product_units
   GROUP BY 1, 2, 3
  HAVING COUNT(*) > 1
)
UPDATE product_units pu
   SET quantity = agg.qty, updated_at = NOW()
  FROM agg
 WHERE pu.id = agg.keep_id;

DELETE FROM product_units pu
USING (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY tenant_id, product_id, unit_id
             ORDER BY created_at, id
           ) AS rn
      FROM product_units
  ) ranked
 WHERE ranked.rn > 1
) dup
WHERE pu.id = dup.id;

CREATE UNIQUE INDEX IF NOT EXISTS product_units_tenant_product_unit_key
  ON public.product_units (tenant_id, product_id, unit_id);

-- 1) وحدة أساس لكل محل (الأكثر استخدامًا في المنتجات، ثم الأقدم)
WITH usage AS (
  SELECT pu.tenant_id, pu.unit_id,
         ROW_NUMBER() OVER (PARTITION BY pu.tenant_id ORDER BY COUNT(*) DESC, MIN(pu.created_at)) AS rn
    FROM product_units pu
   GROUP BY pu.tenant_id, pu.unit_id
), pick AS (
  SELECT tenant_id, unit_id FROM usage WHERE rn = 1
)
UPDATE units u
   SET is_base = true, conversion_factor = 1
  FROM pick
 WHERE u.id = pick.unit_id
   AND NOT EXISTS (
     SELECT 1 FROM units b WHERE b.tenant_id = pick.tenant_id AND b.is_base
   );

-- احتياط: محلات لديها وحدات لكن بلا منتجات
WITH pick AS (
  SELECT DISTINCT ON (tenant_id) tenant_id, id
    FROM units
   WHERE NOT is_base
   ORDER BY tenant_id, created_at
)
UPDATE units u
   SET is_base = true, conversion_factor = 1
  FROM pick
 WHERE u.id = pick.id
   AND NOT EXISTS (
     SELECT 1 FROM units b WHERE b.tenant_id = pick.tenant_id AND b.is_base
   );

-- 2) تطبيع معامل كل (منتج × وحدة)
UPDATE product_units pu
   SET conversion_factor = GREATEST(COALESCE(NULLIF(pu.conversion_factor, 0), 1), 0.0001)
 WHERE pu.conversion_factor IS NULL OR pu.conversion_factor <= 0;

-- 3) تصحيح base_quantity في السجل القديم حسب معامل الوحدة
UPDATE inventory_log il
   SET conversion_factor = COALESCE(pu.conversion_factor, 1),
       base_quantity = il.change_amount * COALESCE(pu.conversion_factor, 1)
  FROM product_units pu
 WHERE pu.product_id = il.product_id
   AND pu.unit_id = il.unit_id
   AND pu.tenant_id = il.tenant_id;

UPDATE inventory_log
   SET conversion_factor = COALESCE(conversion_factor, 1),
       base_quantity = COALESCE(base_quantity, change_amount)
 WHERE base_quantity IS NULL OR conversion_factor IS NULL;

-- 4) إعادة حساب كميات product_units: كل صف = الرصيد الأساسي ÷ معامله
WITH agg AS (
  SELECT tenant_id, product_id,
         SUM(quantity * COALESCE(conversion_factor, 1)) AS base_qty
    FROM product_units
   GROUP BY tenant_id, product_id
)
UPDATE product_units pu
   SET quantity = ROUND(agg.base_qty / GREATEST(COALESCE(pu.conversion_factor, 1), 0.0001), 3),
       updated_at = NOW()
  FROM agg
 WHERE pu.tenant_id = agg.tenant_id
   AND pu.product_id = agg.product_id;

-- 5) إعادة بناء stock من product_units (وحدة الأساس هي المرجع)
DELETE FROM stock;

INSERT INTO stock
  (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity)
SELECT pu.tenant_id, pu.organization_id, pu.product_id, pu.unit_id,
       pu.quantity, COALESCE(pu.min_quantity, 0)
  FROM product_units pu;

COMMIT;
