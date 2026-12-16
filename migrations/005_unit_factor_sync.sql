-- ============================================================
--  005_unit_factor_sync.sql  (Phase 0: unit conversion fix)
--  - units.conversion_factor is the source of truth.
--  - Backfill product_units.conversion_factor from units.
--  - Recompute derived quantities of non-base units from the
--    product's base-unit quantity (current base-unit stock model).
--  - Ensure stock rows exist and mirror product_units quantities.
--  - Keep product_units.conversion_factor + derived quantities in
--    sync when units.conversion_factor changes.
--  - Idempotent.
-- ============================================================

BEGIN;

-- 1) Mirror the store unit factor into every product unit row
UPDATE public.product_units pu
   SET conversion_factor = u.conversion_factor,
       updated_at = NOW()
  FROM public.units u
 WHERE u.id = pu.unit_id
   AND pu.conversion_factor IS DISTINCT FROM u.conversion_factor;

-- 2) Recompute derived quantities for non-base units from the base-unit quantity
WITH base AS (
  SELECT pu.tenant_id, pu.product_id, pu.quantity AS base_qty
    FROM public.product_units pu
    JOIN public.units u ON u.id = pu.unit_id
   WHERE u.is_base = TRUE
)
UPDATE public.product_units target
   SET quantity = ROUND(base.base_qty / GREATEST(u.conversion_factor, 0.0001), 3),
       updated_at = NOW()
  FROM base, public.units u
 WHERE target.tenant_id = base.tenant_id
   AND target.product_id = base.product_id
   AND target.unit_id = u.id
   AND u.is_base = FALSE;

-- 3) Ensure stock rows exist for all product units, then mirror derived quantities
INSERT INTO public.stock
  (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity)
SELECT pu.tenant_id, pu.organization_id, pu.product_id, pu.unit_id,
       pu.quantity, COALESCE(pu.min_quantity, 0)
  FROM public.product_units pu
 WHERE NOT EXISTS (
   SELECT 1
     FROM public.stock s
    WHERE s.tenant_id = pu.tenant_id
      AND s.product_id = pu.product_id
      AND s.unit_id = pu.unit_id
 )
ON CONFLICT (tenant_id, product_id, unit_id) DO NOTHING;

UPDATE public.stock s
   SET quantity = pu.quantity,
       updated_at = NOW()
  FROM public.product_units pu
 WHERE s.tenant_id = pu.tenant_id
   AND s.product_id = pu.product_id
   AND s.unit_id = pu.unit_id
   AND s.quantity IS DISTINCT FROM pu.quantity;

-- 4) Force the product-unit factor to follow the unit definition, on insert / unit change
CREATE OR REPLACE FUNCTION public.sync_product_unit_conversion_factor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  unit_factor numeric;
BEGIN
  SELECT u.conversion_factor
    INTO unit_factor
    FROM public.units u
   WHERE u.id = NEW.unit_id;

  IF unit_factor IS NOT NULL AND unit_factor > 0 THEN
    NEW.conversion_factor := unit_factor;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS product_units_sync_conversion_factor ON public.product_units;
CREATE TRIGGER product_units_sync_conversion_factor
BEFORE INSERT OR UPDATE OF unit_id, conversion_factor ON public.product_units
FOR EACH ROW EXECUTE FUNCTION public.sync_product_unit_conversion_factor();

-- 5) When a unit's factor changes, sync product units + derived quantities + stock
CREATE OR REPLACE FUNCTION public.sync_unit_conversion_factor_to_products()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.conversion_factor IS DISTINCT FROM OLD.conversion_factor THEN
    UPDATE public.product_units target
       SET conversion_factor = NEW.conversion_factor,
           quantity = CASE
             WHEN NEW.is_base THEN target.quantity
             ELSE COALESCE(
               (SELECT ROUND(bp.quantity / GREATEST(NEW.conversion_factor, 0.0001), 3)
                  FROM public.product_units bp
                  JOIN public.units bu ON bu.id = bp.unit_id AND bu.is_base = TRUE
                 WHERE bp.tenant_id = target.tenant_id
                   AND bp.product_id = target.product_id
                 LIMIT 1),
               target.quantity
             )
           END,
           updated_at = NOW()
     WHERE target.unit_id = NEW.id
       AND target.tenant_id = NEW.tenant_id;

    UPDATE public.stock s
       SET quantity = target.quantity,
           updated_at = NOW()
      FROM public.product_units target
     WHERE target.unit_id = NEW.id
       AND target.tenant_id = NEW.tenant_id
       AND s.tenant_id = target.tenant_id
       AND s.product_id = target.product_id
       AND s.unit_id = target.unit_id;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS units_sync_conversion_factor_products ON public.units;
CREATE TRIGGER units_sync_conversion_factor_products
AFTER UPDATE OF conversion_factor ON public.units
FOR EACH ROW EXECUTE FUNCTION public.sync_unit_conversion_factor_to_products();

CREATE INDEX IF NOT EXISTS product_units_unit_tenant_idx
  ON public.product_units (unit_id, tenant_id);

COMMIT;
