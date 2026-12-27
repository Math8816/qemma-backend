-- ============================================================
--  020_drug_catalog.sql
--  Read-only Egyptian drug reference catalog.
--  Source: https://github.com/mahmoudfalous/eg-drugs
--  Data license: CC BY 4.0 (attribution required in the product).
--  The dataset itself is imported separately from data/eg-drugs/eg_drugs.csv.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.drug_catalog (
  id integer PRIMARY KEY,
  name text,
  arabic text,
  active text,
  company text,
  price text,
  oldprice text,
  barcode text,
  barcode_valid text,
  slug text,
  units text,
  description text,
  uses text
);

CREATE INDEX IF NOT EXISTS drug_catalog_barcode_idx
  ON public.drug_catalog (barcode)
  WHERE barcode IS NOT NULL AND barcode <> '';

CREATE INDEX IF NOT EXISTS drug_catalog_name_lower_idx
  ON public.drug_catalog (lower(name));

CREATE INDEX IF NOT EXISTS drug_catalog_arabic_lower_idx
  ON public.drug_catalog (lower(arabic));

CREATE INDEX IF NOT EXISTS drug_catalog_active_lower_idx
  ON public.drug_catalog (lower(active));

CREATE INDEX IF NOT EXISTS drug_catalog_company_lower_idx
  ON public.drug_catalog (lower(company));

COMMENT ON TABLE public.drug_catalog IS
  'Egyptian Drug Database (eg-drugs) by Mahmoud Mohamed, CC BY 4.0 — https://github.com/mahmoudfalous/eg-drugs';

ALTER TABLE public.drug_catalog ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS drug_catalog_read ON public.drug_catalog;
CREATE POLICY drug_catalog_read
  ON public.drug_catalog
  FOR SELECT
  TO PUBLIC
  USING (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app') THEN
    EXECUTE 'GRANT SELECT ON public.drug_catalog TO qemma_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT ON public.drug_catalog TO service_role';
  END IF;
END
$$;

COMMIT;
