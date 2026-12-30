-- ═══════════════════════════════════════════════════════════
--  024_default_base_unit.sql
--  - Allow an atomic base-unit switch before any stock/transactions.
--  - Seed default_unit_id for tenants with exactly one active template.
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

-- Default base template for tenants that have one unambiguous active template.
INSERT INTO public.settings (tenant_id, key, value, created_at, updated_at)
SELECT u.tenant_id, 'default_unit_id', u.id::text, NOW(), NOW()
  FROM public.units u
 WHERE u.is_active = true
   AND (
     SELECT COUNT(*) FROM public.units u2
      WHERE u2.tenant_id = u.tenant_id AND u2.is_active = true
   ) = 1
   AND NOT EXISTS (
     SELECT 1 FROM public.settings s
      WHERE s.tenant_id = u.tenant_id AND s.key = 'default_unit_id'
   )
ON CONFLICT (tenant_id, key) DO NOTHING;

COMMIT;
