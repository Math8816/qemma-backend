-- ═══════════════════════════════════════════════════════════
--  026_document_number_uniqueness.sql
--  Enforce unique invoice/return numbers per tenant.
--  Existing duplicates are reported instead of silently renumbered.
-- ═══════════════════════════════════════════════════════════

BEGIN;

DO $$
DECLARE
  dup record;
BEGIN
  SELECT tenant_id, invoice_number, COUNT(*)::int AS count
    INTO dup
    FROM public.sales_invoices
   GROUP BY tenant_id, invoice_number
  HAVING COUNT(*) > 1
   LIMIT 1;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'duplicate_sales_invoice_numbers: tenant %, invoice %, count %',
      dup.tenant_id, dup.invoice_number, dup.count
      USING ERRCODE = '23505';
  END IF;

  SELECT tenant_id, invoice_number, COUNT(*)::int AS count
    INTO dup
    FROM public.purchase_invoices
   GROUP BY tenant_id, invoice_number
  HAVING COUNT(*) > 1
   LIMIT 1;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'duplicate_purchase_invoice_numbers: tenant %, invoice %, count %',
      dup.tenant_id, dup.invoice_number, dup.count
      USING ERRCODE = '23505';
  END IF;

  SELECT tenant_id, return_number, COUNT(*)::int AS count
    INTO dup
    FROM public.returns
   GROUP BY tenant_id, return_number
  HAVING COUNT(*) > 1
   LIMIT 1;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'duplicate_return_numbers: tenant %, return %, count %',
      dup.tenant_id, dup.return_number, dup.count
      USING ERRCODE = '23505';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_invoices_tenant_number
  ON public.sales_invoices (tenant_id, invoice_number);

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_invoices_tenant_number
  ON public.purchase_invoices (tenant_id, invoice_number);

CREATE UNIQUE INDEX IF NOT EXISTS uq_returns_tenant_number
  ON public.returns (tenant_id, return_number);

COMMIT;
