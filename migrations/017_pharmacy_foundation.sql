-- ============================================================
--  017_pharmacy_foundation.sql
--  Pharmacy Lite foundation (same database, modular monolith):
--  - tenants.pharmacy_enabled feature gate
--  - product_batches
--  - pharmacy_product_details
--  - active_ingredients
--  - inventory_batch_allocations (Option A: invoice line/batch split)
--  - inventory_log.batch_id (nullable)
--  - Tenant/organization RLS + app/service grants
-- ============================================================

BEGIN;

-- 1) Feature gate (admin-managed)
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS pharmacy_enabled boolean NOT NULL DEFAULT false;

-- 2) Pharmacy-specific product details
CREATE TABLE IF NOT EXISTS public.pharmacy_product_details (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  dosage_form text,
  strength text,
  route text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT pharmacy_product_details_product_key UNIQUE (product_id)
);

CREATE INDEX IF NOT EXISTS pharmacy_product_details_tenant_idx
  ON public.pharmacy_product_details (tenant_id);
CREATE INDEX IF NOT EXISTS pharmacy_product_details_org_idx
  ON public.pharmacy_product_details (organization_id);

-- 3) Medicine batches (quantity is stored in the base unit)
CREATE TABLE IF NOT EXISTS public.product_batches (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  batch_number text NOT NULL,
  expiry_date date NOT NULL,
  quantity_base numeric(18,3) NOT NULL DEFAULT 0
    CONSTRAINT product_batches_quantity_nonnegative CHECK (quantity_base >= 0),
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT product_batches_tenant_product_batch_key
    UNIQUE (tenant_id, product_id, batch_number)
);

CREATE INDEX IF NOT EXISTS product_batches_fefo_idx
  ON public.product_batches (tenant_id, product_id, expiry_date)
  WHERE quantity_base > 0;
CREATE INDEX IF NOT EXISTS product_batches_expiry_idx
  ON public.product_batches (tenant_id, expiry_date)
  WHERE quantity_base > 0;
CREATE INDEX IF NOT EXISTS product_batches_org_idx
  ON public.product_batches (organization_id);

-- 4) Active ingredients linked to the product (pharmacy substitution search)
CREATE TABLE IF NOT EXISTS public.active_ingredients (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  name text NOT NULL,
  strength text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT active_ingredients_product_name_key UNIQUE (product_id, name)
);

CREATE INDEX IF NOT EXISTS active_ingredients_tenant_product_idx
  ON public.active_ingredients (tenant_id, product_id);
CREATE INDEX IF NOT EXISTS active_ingredients_name_idx
  ON public.active_ingredients (tenant_id, lower(name));

-- 5) Batch allocations: one invoice line may consume/receive multiple batches
--    source_type/source_id identify the owning document; source_item_id identifies
--    the line (sale line, purchase line, return line, ...). Direction distinguishes
--    consumption from restoration/receipt.
CREATE TABLE IF NOT EXISTS public.inventory_batch_allocations (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES public.product_batches(id) ON DELETE CASCADE,
  source_type text NOT NULL
    CONSTRAINT inventory_batch_allocations_source_type_check
    CHECK (source_type IN (
      'sale', 'sale_return', 'sale_void', 'purchase', 'purchase_return', 'adjustment'
    )),
  source_id uuid NOT NULL,
  source_item_id uuid,
  direction text NOT NULL
    CONSTRAINT inventory_batch_allocations_direction_check
    CHECK (direction IN ('consume', 'restore', 'receive')),
  quantity_base numeric(18,3) NOT NULL
    CONSTRAINT inventory_batch_allocations_quantity_positive CHECK (quantity_base > 0),
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT inventory_batch_allocations_item_batch_key
    UNIQUE (tenant_id, source_type, source_item_id, batch_id, direction)
);

CREATE INDEX IF NOT EXISTS inventory_batch_allocations_batch_idx
  ON public.inventory_batch_allocations (tenant_id, batch_id);
CREATE INDEX IF NOT EXISTS inventory_batch_allocations_source_idx
  ON public.inventory_batch_allocations (source_type, source_id);
CREATE INDEX IF NOT EXISTS inventory_batch_allocations_item_idx
  ON public.inventory_batch_allocations (source_item_id);
CREATE INDEX IF NOT EXISTS inventory_batch_allocations_product_idx
  ON public.inventory_batch_allocations (tenant_id, product_id);

-- 6) Optional batch reference on the existing stock movement log
ALTER TABLE public.inventory_log
  ADD COLUMN IF NOT EXISTS batch_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'inventory_log_batch_id_fkey'
       AND conrelid = 'public.inventory_log'::regclass
  ) THEN
    ALTER TABLE public.inventory_log
      ADD CONSTRAINT inventory_log_batch_id_fkey
      FOREIGN KEY (batch_id) REFERENCES public.product_batches(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS inventory_log_batch_idx
  ON public.inventory_log (tenant_id, batch_id)
  WHERE batch_id IS NOT NULL;

-- 7) Tenant/organization row-level security
ALTER TABLE public.pharmacy_product_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.active_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_batch_allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pharmacy_product_details_all ON public.pharmacy_product_details;
CREATE POLICY pharmacy_product_details_all ON public.pharmacy_product_details
  AS PERMISSIVE FOR ALL TO PUBLIC
  USING (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  )
  WITH CHECK (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  );

DROP POLICY IF EXISTS product_batches_all ON public.product_batches;
CREATE POLICY product_batches_all ON public.product_batches
  AS PERMISSIVE FOR ALL TO PUBLIC
  USING (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  )
  WITH CHECK (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  );

DROP POLICY IF EXISTS active_ingredients_all ON public.active_ingredients;
CREATE POLICY active_ingredients_all ON public.active_ingredients
  AS PERMISSIVE FOR ALL TO PUBLIC
  USING (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  )
  WITH CHECK (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  );

DROP POLICY IF EXISTS inventory_batch_allocations_all ON public.inventory_batch_allocations;
CREATE POLICY inventory_batch_allocations_all ON public.inventory_batch_allocations
  AS PERMISSIVE FOR ALL TO PUBLIC
  USING (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  )
  WITH CHECK (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR organization_id = user_organization_id()
  );

-- 8) Grants for the limited application role and privileged service role
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.pharmacy_product_details TO qemma_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_batches TO qemma_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.active_ingredients TO qemma_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_batch_allocations TO qemma_app';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.pharmacy_product_details TO service_role';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_batches TO service_role';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.active_ingredients TO service_role';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_batch_allocations TO service_role';
  END IF;
END
$$;

COMMIT;
