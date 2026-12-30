-- ═══════════════════════════════════════════════════════════
--  023_product_unit_base.sql
--  Product-specific units:
--  - units becomes a name/type template catalog (legacy conversion/base
--    columns are no longer the source of truth).
--  - product_units owns conversion_factor + is_base per product.
--  - one base unit per product (not per tenant).
--  - invoice items keep a conversion snapshot for returns/history.
--  Idempotent and safe to rerun.
-- ═══════════════════════════════════════════════════════════

BEGIN;

-- 1) Remove legacy triggers/functions that forced a shared unit factor.
DROP TRIGGER IF EXISTS product_units_sync_conversion_factor ON public.product_units;
DROP TRIGGER IF EXISTS units_sync_conversion_factor_products ON public.units;
DROP FUNCTION IF EXISTS public.sync_product_unit_conversion_factor();
DROP FUNCTION IF EXISTS public.sync_unit_conversion_factor_to_products();

-- 2) Product-level base unit.
ALTER TABLE public.product_units
  ADD COLUMN IF NOT EXISTS is_base boolean NOT NULL DEFAULT false;

-- Backfill: prefer the old tenant base, then factor=1, then the earliest row.
WITH ranked AS (
  SELECT
    pu.id,
    ROW_NUMBER() OVER (
      PARTITION BY pu.tenant_id, pu.product_id
      ORDER BY
        CASE WHEN u.is_base THEN 0 ELSE 1 END,
        CASE WHEN COALESCE(pu.conversion_factor, 1) = 1 THEN 0 ELSE 1 END,
        COALESCE(pu.conversion_factor, 1),
        pu.created_at,
        pu.id
    ) AS rn
  FROM public.product_units pu
  LEFT JOIN public.units u ON u.id = pu.unit_id
)
UPDATE public.product_units pu
   SET is_base = (ranked.rn = 1)
  FROM ranked
 WHERE pu.id = ranked.id
   AND NOT EXISTS (
     SELECT 1 FROM public.product_units b
      WHERE b.tenant_id = pu.tenant_id
        AND b.product_id = pu.product_id
        AND b.is_base = true
   );

-- Products with no units at all receive the old tenant base unit as their
-- product base. This keeps legacy products usable until the user edits them.
INSERT INTO public.product_units
  (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity,
   conversion_factor, is_base)
SELECT p.tenant_id, p.organization_id, p.id, u.id, 0, 0, 1, true
  FROM public.products p
  JOIN public.units u
    ON u.tenant_id = p.tenant_id
   AND u.is_base = true
   AND u.is_active = true
 WHERE NOT EXISTS (
   SELECT 1 FROM public.product_units pu
    WHERE pu.product_id = p.id
      AND pu.tenant_id = p.tenant_id
 )
ON CONFLICT (tenant_id, product_id, unit_id) DO NOTHING;

-- Exactly one base per product. A product with no units is valid only
-- transiently; product creation now creates its base row.
DROP INDEX IF EXISTS public.product_units_one_base_per_product;
CREATE UNIQUE INDEX product_units_one_base_per_product
  ON public.product_units (tenant_id, product_id)
  WHERE is_base;

-- 3) Conversion snapshots on invoice/return lines for future returns.
ALTER TABLE public.sales_invoice_items
  ADD COLUMN IF NOT EXISTS conversion_factor numeric,
  ADD COLUMN IF NOT EXISTS base_quantity numeric;

ALTER TABLE public.purchase_invoice_items
  ADD COLUMN IF NOT EXISTS conversion_factor numeric,
  ADD COLUMN IF NOT EXISTS base_quantity numeric;

ALTER TABLE public.return_items
  ADD COLUMN IF NOT EXISTS conversion_factor numeric,
  ADD COLUMN IF NOT EXISTS base_quantity numeric;

-- 4) Protect product-unit invariants at the database layer.
CREATE OR REPLACE FUNCTION public.guard_product_unit_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_base AND COALESCE(NEW.conversion_factor, 1) <> 1 THEN
      RAISE EXCEPTION 'base_unit_factor_must_be_one'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.is_base IS DISTINCT FROM OLD.is_base AND OLD.is_base THEN
      RAISE EXCEPTION 'base_unit_cannot_be_unset'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.is_base AND COALESCE(NEW.conversion_factor, 1) <> 1 THEN
      RAISE EXCEPTION 'base_unit_factor_must_be_one'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.conversion_factor IS DISTINCT FROM OLD.conversion_factor
       AND EXISTS (
         SELECT 1 FROM public.inventory_log il
          WHERE il.tenant_id = OLD.tenant_id
            AND il.product_id = OLD.product_id
            AND il.unit_id = OLD.unit_id
       ) THEN
      RAISE EXCEPTION 'conversion_factor_locked'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- Allow ON DELETE CASCADE when the parent product itself is being deleted.
    IF NOT EXISTS (
      SELECT 1 FROM public.products p
       WHERE p.id = OLD.product_id AND p.tenant_id = OLD.tenant_id
    ) THEN
      RETURN OLD;
    END IF;

    IF OLD.is_base THEN
      RAISE EXCEPTION 'base_unit_cannot_be_deleted'
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.inventory_log il
       WHERE il.tenant_id = OLD.tenant_id
         AND il.product_id = OLD.product_id
         AND il.unit_id = OLD.unit_id
    ) THEN
      RAISE EXCEPTION 'product_unit_has_transactions'
        USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS guard_product_unit_changes ON public.product_units;
CREATE TRIGGER guard_product_unit_changes
BEFORE INSERT OR UPDATE OR DELETE ON public.product_units
FOR EACH ROW EXECUTE FUNCTION public.guard_product_unit_changes();

-- 5) units is now a name/type template catalog. Drop the legacy shared
--    factor/base fields after their values were used for the backfill above.
DROP INDEX IF EXISTS public.units_one_base_per_tenant;
ALTER TABLE public.units
  DROP COLUMN IF EXISTS is_base,
  DROP COLUMN IF EXISTS conversion_factor;

COMMIT;
