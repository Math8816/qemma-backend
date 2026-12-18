-- ============================================================
--  007_regions.sql  (Store regions + customers.region_id)
--  - Regions are tenant/organization scoped reference data.
--  - Customers can optionally belong to one region.
--  - Idempotent.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.regions (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  name text NOT NULL,
  code text,
  description text,
  is_active boolean DEFAULT true,
  tenant_id uuid,
  organization_id uuid,
  created_at timestamp with time zone DEFAULT now(),
  updated_at timestamp with time zone DEFAULT now()
);

CREATE INDEX IF NOT EXISTS regions_tenant_name_idx
  ON public.regions (tenant_id, name);

CREATE INDEX IF NOT EXISTS regions_organization_id_idx
  ON public.regions (organization_id);

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS region_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'customers_region_id_fkey'
       AND conrelid = 'public.customers'::regclass
  ) THEN
    ALTER TABLE public.customers
      ADD CONSTRAINT customers_region_id_fkey
      FOREIGN KEY (region_id) REFERENCES public.regions(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS customers_region_id_idx
  ON public.customers (region_id);

ALTER TABLE public.regions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS regions_all ON public.regions;
CREATE POLICY regions_all ON public.regions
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.regions TO qemma_app';
  END IF;
END
$$;

COMMIT;
