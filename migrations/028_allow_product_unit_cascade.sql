-- ═══════════════════════════════════════════════════════════
--  028_allow_product_unit_cascade.sql
--  Fix platform wipe:
--  product_units is ON DELETE CASCADE from tenants, organizations,
--  products and units. The guard must allow base-unit rows to cascade
--  when any owning parent is being deleted. Direct deletion of a base
--  unit is still blocked.
--  Idempotent.
-- ═══════════════════════════════════════════════════════════

BEGIN;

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
    IF NEW.is_base IS DISTINCT FROM OLD.is_base
       AND OLD.is_base
       AND NOT NEW.is_base THEN
      IF COALESCE(current_setting('app.allow_base_swap', true), '') <> 'on' THEN
        RAISE EXCEPTION 'base_unit_cannot_be_unset'
          USING ERRCODE = '23514';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.inventory_log il
         WHERE il.tenant_id = OLD.tenant_id
           AND il.product_id = OLD.product_id
      ) THEN
        RAISE EXCEPTION 'base_unit_locked'
          USING ERRCODE = '23514';
      END IF;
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
    -- Allow ON DELETE CASCADE when the parent product is being deleted.
    IF NOT EXISTS (
      SELECT 1 FROM public.products p
       WHERE p.id = OLD.product_id AND p.tenant_id = OLD.tenant_id
    ) THEN
      RETURN OLD;
    END IF;

    -- Allow ON DELETE CASCADE when the parent tenant is being deleted.
    IF NOT EXISTS (
      SELECT 1 FROM public.tenants t
       WHERE t.id = OLD.tenant_id
    ) THEN
      RETURN OLD;
    END IF;

    -- Allow ON DELETE CASCADE when the parent organization is being deleted.
    IF OLD.organization_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.organizations o
       WHERE o.id = OLD.organization_id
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

COMMIT;
