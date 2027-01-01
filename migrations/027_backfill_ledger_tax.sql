-- ═══════════════════════════════════════════════════════════
--  027_backfill_ledger_tax.sql
--  Backfill tax_amount / tax_rate / subtotal on historical
--  invoice and return ledger entries. Reversal entries are given
--  the opposite sign so reports net correctly.
-- ═══════════════════════════════════════════════════════════

BEGIN;

UPDATE public.ledger_entries le
   SET tax_amount = si.tax,
       tax_rate = COALESCE(
         NULLIF(si.tax_percent, 0),
         CASE
           WHEN (si.total - si.tax) > 0
             THEN (si.tax / (si.total - si.tax)) * 100
           ELSE 0
         END
       ),
       subtotal = si.total - si.tax
  FROM public.sales_invoices si
 WHERE le.tenant_id = si.tenant_id
   AND le.reference_id = si.id
   AND le.account_type = 'customer'
   AND le.entry_type = 'invoice'
   AND COALESCE(le.tax_amount, 0) = 0
   AND COALESCE(si.tax, 0) <> 0;

UPDATE public.ledger_entries le
   SET tax_amount = pi.tax,
       tax_rate = COALESCE(
         NULLIF(pi.tax_percent, 0),
         CASE
           WHEN (pi.total - pi.tax) > 0
             THEN (pi.tax / (pi.total - pi.tax)) * 100
           ELSE 0
         END
       ),
       subtotal = pi.total - pi.tax
  FROM public.purchase_invoices pi
 WHERE le.tenant_id = pi.tenant_id
   AND le.reference_id = pi.id
   AND le.account_type = 'supplier'
   AND le.entry_type = 'invoice'
   AND COALESCE(le.tax_amount, 0) = 0
   AND COALESCE(pi.tax, 0) <> 0;

UPDATE public.ledger_entries le
   SET tax_amount = CASE
         WHEN COALESCE((le.metadata ->> 'reversal')::boolean, false)
           THEN COALESCE(r.tax, 0)
         ELSE -COALESCE(r.tax, 0)
       END,
       tax_rate = CASE
         WHEN (COALESCE(r.subtotal, 0) - COALESCE(r.discount, 0)) > 0
           THEN (COALESCE(r.tax, 0) /
                 (COALESCE(r.subtotal, 0) - COALESCE(r.discount, 0))) * 100
         ELSE 0
       END,
       subtotal = CASE
         WHEN COALESCE((le.metadata ->> 'reversal')::boolean, false)
           THEN COALESCE(r.subtotal, 0) - COALESCE(r.discount, 0)
         ELSE -(COALESCE(r.subtotal, 0) - COALESCE(r.discount, 0))
       END
  FROM public.returns r
 WHERE le.tenant_id = r.tenant_id
   AND le.reference_id = r.id
   AND le.entry_type = 'return'
   AND COALESCE(le.tax_amount, 0) = 0
   AND COALESCE(r.tax, 0) <> 0;

COMMIT;
