-- ============================================================
--  022_drug_catalog_product_fields.sql
--  Link a tenant medicine/product to the global Egyptian drug catalog.
-- ============================================================

BEGIN;

ALTER TABLE public.pharmacy_product_details
  ADD COLUMN IF NOT EXISTS catalog_id integer,
  ADD COLUMN IF NOT EXISTS arabic_name text,
  ADD COLUMN IF NOT EXISTS english_name text,
  ADD COLUMN IF NOT EXISTS catalog_class text,
  ADD COLUMN IF NOT EXISTS uses text;

CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_product_details_tenant_catalog_key
  ON public.pharmacy_product_details (tenant_id, catalog_id)
  WHERE catalog_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS pharmacy_product_details_catalog_id_idx
  ON public.pharmacy_product_details (catalog_id);

COMMENT ON COLUMN public.pharmacy_product_details.catalog_id IS
  'Source row id from public.drug_catalog; null for manually created medicines';

COMMENT ON COLUMN public.pharmacy_product_details.english_name IS
  'English commercial name from the drug catalog';

COMMENT ON COLUMN public.pharmacy_product_details.arabic_name IS
  'Arabic commercial name from the drug catalog';

COMMENT ON COLUMN public.pharmacy_product_details.catalog_class IS
  'Classification from the drug catalog description field';

COMMENT ON COLUMN public.pharmacy_product_details.uses IS
  'Indications/usage text from the drug catalog';

COMMIT;
