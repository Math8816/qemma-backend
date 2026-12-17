-- ============================================================
--  006_invoice_percent_fields.sql
--  - Store the tax/discount percentages on sales and purchase invoices
--    so linked returns can reproduce the original invoice adjustments.
--  - Backfill existing invoice percentages and item discounts from their
--    stored amounts.
--  - Idempotent.
-- ============================================================

BEGIN;

ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS discount_percent numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_percent numeric NOT NULL DEFAULT 0;

ALTER TABLE public.purchase_invoices
  ADD COLUMN IF NOT EXISTS discount_percent numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_percent numeric NOT NULL DEFAULT 0;

-- Backfill item-level discounts for old invoices (line total = (price - discount) * qty).
UPDATE public.sales_invoice_items
   SET discount = ROUND(GREATEST(0, price - (total / quantity)), 3)
 WHERE COALESCE(discount, 0) = 0
   AND quantity IS NOT NULL AND quantity <> 0
   AND price IS NOT NULL AND total IS NOT NULL
   AND price * quantity > total + 0.0005;

UPDATE public.purchase_invoice_items
   SET discount = ROUND(GREATEST(0, cost - (total / quantity)), 3)
 WHERE COALESCE(discount, 0) = 0
   AND quantity IS NOT NULL AND quantity <> 0
   AND cost IS NOT NULL AND total IS NOT NULL
   AND cost * quantity > total + 0.0005;

-- Backfill discount percentage where the stored amount shows one.
UPDATE public.sales_invoices
   SET discount_percent = ROUND((discount / subtotal) * 100, 3)
 WHERE COALESCE(discount_percent, 0) = 0
   AND COALESCE(discount, 0) <> 0
   AND subtotal > 0;

UPDATE public.purchase_invoices
   SET discount_percent = ROUND((discount / subtotal) * 100, 3)
 WHERE COALESCE(discount_percent, 0) = 0
   AND COALESCE(discount, 0) <> 0
   AND subtotal > 0;

-- Backfill tax percentage on the taxable amount (subtotal - discount).
UPDATE public.sales_invoices
   SET tax_percent = ROUND((tax / (subtotal - discount)) * 100, 3)
 WHERE COALESCE(tax_percent, 0) = 0
   AND COALESCE(tax, 0) <> 0
   AND (subtotal - discount) > 0;

UPDATE public.purchase_invoices
   SET tax_percent = ROUND((tax / (subtotal - discount)) * 100, 3)
 WHERE COALESCE(tax_percent, 0) = 0
   AND COALESCE(tax, 0) <> 0
   AND (subtotal - discount) > 0;

COMMIT;
