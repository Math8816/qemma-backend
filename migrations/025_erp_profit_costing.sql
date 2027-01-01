-- ═══════════════════════════════════════════════════════════
--  025_erp_profit_costing.sql
--  ERP-consistent gross-profit foundation:
--  - One weighted-average cost per product in the base unit.
--  - Purchase costs are averaged in base units; all product units derive
--    their cost from that base cost.
--  - Sales and returns persist their own COGS/profit snapshots.
--  - inventory_log stores the cost per base unit alongside the selected-unit
--    cost so reports never multiply base quantity by a selected-unit cost.
--  - Historical rows are backfilled from the best available source.
--  Idempotent and safe to rerun.
-- ═══════════════════════════════════════════════════════════

BEGIN;

-- ─── 1) Canonical product cost (per base unit) ───────────────
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS weighted_avg_cost numeric;

-- ─── 2) Cost snapshots ───────────────────────────────────────
ALTER TABLE public.inventory_log
  ADD COLUMN IF NOT EXISTS base_unit_cost numeric;

ALTER TABLE public.sales_invoice_items
  ADD COLUMN IF NOT EXISTS cost numeric,
  ADD COLUMN IF NOT EXISTS base_unit_cost numeric,
  ADD COLUMN IF NOT EXISTS cost_total numeric;

ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS cost_total numeric,
  ADD COLUMN IF NOT EXISTS profit numeric;

ALTER TABLE public.purchase_invoice_items
  ADD COLUMN IF NOT EXISTS base_unit_cost numeric;

ALTER TABLE public.return_items
  ADD COLUMN IF NOT EXISTS cost numeric,
  ADD COLUMN IF NOT EXISTS base_unit_cost numeric,
  ADD COLUMN IF NOT EXISTS cost_total numeric;

ALTER TABLE public.returns
  ADD COLUMN IF NOT EXISTS cost_total numeric,
  ADD COLUMN IF NOT EXISTS profit numeric;

-- ─── 3) Backfill unit snapshots on all transaction lines ─────
UPDATE public.sales_invoice_items sii
   SET conversion_factor = COALESCE(sii.conversion_factor, pu.conversion_factor, 1),
       base_quantity = COALESCE(
         sii.base_quantity,
         sii.quantity * COALESCE(sii.conversion_factor, pu.conversion_factor, 1)
       )
  FROM public.product_units pu
 WHERE pu.product_id = sii.product_id
   AND pu.unit_id = sii.unit_id
   AND pu.tenant_id = sii.tenant_id
   AND (sii.conversion_factor IS NULL OR sii.base_quantity IS NULL);

UPDATE public.sales_invoice_items
   SET conversion_factor = COALESCE(conversion_factor, 1),
       base_quantity = COALESCE(base_quantity, quantity * COALESCE(conversion_factor, 1))
 WHERE conversion_factor IS NULL OR base_quantity IS NULL;

UPDATE public.purchase_invoice_items pii
   SET conversion_factor = COALESCE(pii.conversion_factor, pu.conversion_factor, 1),
       base_quantity = COALESCE(
         pii.base_quantity,
         pii.quantity * COALESCE(pii.conversion_factor, pu.conversion_factor, 1)
       )
  FROM public.product_units pu
 WHERE pu.product_id = pii.product_id
   AND pu.unit_id = pii.unit_id
   AND pu.tenant_id = pii.tenant_id
   AND (pii.conversion_factor IS NULL OR pii.base_quantity IS NULL);

UPDATE public.purchase_invoice_items
   SET conversion_factor = COALESCE(conversion_factor, 1),
       base_quantity = COALESCE(base_quantity, quantity * COALESCE(conversion_factor, 1)),
       base_unit_cost = COALESCE(
         base_unit_cost,
         cost / GREATEST(COALESCE(conversion_factor, 1), 0.0001)
       )
 WHERE conversion_factor IS NULL
    OR base_quantity IS NULL
    OR base_unit_cost IS NULL;

UPDATE public.return_items ri
   SET conversion_factor = COALESCE(ri.conversion_factor, pu.conversion_factor, 1),
       base_quantity = COALESCE(
         ri.base_quantity,
         ri.quantity * COALESCE(ri.conversion_factor, pu.conversion_factor, 1)
       )
  FROM public.product_units pu
 WHERE pu.product_id = ri.product_id
   AND pu.unit_id = ri.unit_id
   AND pu.tenant_id = ri.tenant_id
   AND (ri.conversion_factor IS NULL OR ri.base_quantity IS NULL);

UPDATE public.return_items
   SET conversion_factor = COALESCE(conversion_factor, 1),
       base_quantity = COALESCE(base_quantity, quantity * COALESCE(conversion_factor, 1))
 WHERE conversion_factor IS NULL OR base_quantity IS NULL;

-- ─── 4) Backfill inventory cost per base unit ────────────────
UPDATE public.inventory_log
   SET base_unit_cost = CASE
         WHEN COALESCE(conversion_factor, 0) > 0
           THEN COALESCE(unit_cost, 0) / conversion_factor
         ELSE COALESCE(unit_cost, 0)
       END
 WHERE base_unit_cost IS NULL;

-- ─── 5) Seed product weighted average from the best legacy cost ─
UPDATE public.products p
   SET weighted_avg_cost = COALESCE(
         (
           SELECT pu.cost
             FROM public.product_units pu
            WHERE pu.tenant_id = p.tenant_id
              AND pu.product_id = p.id
              AND pu.is_base = true
              AND COALESCE(pu.cost, 0) > 0
            LIMIT 1
         ),
         (
           SELECT pu.cost / GREATEST(COALESCE(pu.conversion_factor, 1), 0.0001)
             FROM public.product_units pu
            WHERE pu.tenant_id = p.tenant_id
              AND pu.product_id = p.id
              AND COALESCE(pu.cost, 0) > 0
            ORDER BY pu.conversion_factor, pu.created_at
            LIMIT 1
         ),
         0
       )
 WHERE p.weighted_avg_cost IS NULL;

-- Keep every unit's displayed cost consistent with the base-unit average.
UPDATE public.product_units pu
   SET cost = ROUND(
         COALESCE(p.weighted_avg_cost, 0) *
         GREATEST(COALESCE(pu.conversion_factor, 1), 0.0001),
         6
       ),
       updated_at = NOW()
  FROM public.products p
 WHERE p.id = pu.product_id
   AND p.tenant_id = pu.tenant_id
   AND pu.cost IS DISTINCT FROM ROUND(
         COALESCE(p.weighted_avg_cost, 0) *
         GREATEST(COALESCE(pu.conversion_factor, 1), 0.0001),
         6
       );

-- ─── 6) Backfill historical sales-line COGS from inventory_log ─
WITH item_base AS (
  SELECT sii.id,
         sii.invoice_id,
         sii.product_id,
         sii.unit_id,
         sii.quantity,
         COALESCE(
           NULLIF(sii.base_quantity, 0),
           sii.quantity * COALESCE(sii.conversion_factor, 1)
         ) AS base_qty
    FROM public.sales_invoice_items sii
   WHERE sii.cost_total IS NULL
),
sale_cost AS (
  SELECT il.reference_id AS invoice_id,
         il.product_id,
         il.unit_id,
         SUM(
           ABS(COALESCE(il.base_quantity, il.change_amount)) *
           COALESCE(il.base_unit_cost, 0)
         ) AS cogs,
         SUM(ABS(COALESCE(il.base_quantity, il.change_amount))) AS base_qty
    FROM public.inventory_log il
   WHERE il.entry_type = 'sale'
     AND il.reference_id IS NOT NULL
   GROUP BY il.reference_id, il.product_id, il.unit_id
),
shares AS (
  SELECT ib.id,
         ib.quantity,
         ib.base_qty,
         sc.cogs,
         SUM(ib.base_qty) OVER (
           PARTITION BY ib.invoice_id, ib.product_id, ib.unit_id
         ) AS total_base_qty
    FROM item_base ib
    JOIN sale_cost sc
      ON sc.invoice_id = ib.invoice_id
     AND sc.product_id = ib.product_id
     AND sc.unit_id = ib.unit_id
)
UPDATE public.sales_invoice_items sii
   SET base_unit_cost = CASE
         WHEN sh.total_base_qty > 0 THEN sh.cogs / sh.total_base_qty
         ELSE sii.base_unit_cost
       END,
       cost_total = CASE
         WHEN sh.total_base_qty > 0 THEN sh.cogs * sh.base_qty / sh.total_base_qty
         ELSE sii.cost_total
       END,
       cost = CASE
         WHEN sh.total_base_qty > 0 AND sii.quantity > 0
           THEN (sh.cogs * sh.base_qty / sh.total_base_qty) / sii.quantity
         ELSE sii.cost
       END
  FROM shares sh
 WHERE sii.id = sh.id;

-- Fallback for legacy lines without sale movements.
UPDATE public.sales_invoice_items sii
   SET base_unit_cost = COALESCE(p.weighted_avg_cost, 0),
       cost = COALESCE(p.weighted_avg_cost, 0) * COALESCE(sii.conversion_factor, 1),
       cost_total = COALESCE(p.weighted_avg_cost, 0) *
                    COALESCE(
                      NULLIF(sii.base_quantity, 0),
                      sii.quantity * COALESCE(sii.conversion_factor, 1)
                    )
  FROM public.products p
 WHERE p.id = sii.product_id
   AND p.tenant_id = sii.tenant_id
   AND sii.cost_total IS NULL;

UPDATE public.sales_invoice_items
   SET cost = COALESCE(cost, 0),
       base_unit_cost = COALESCE(base_unit_cost, 0),
       cost_total = COALESCE(cost_total, 0)
 WHERE cost IS NULL OR base_unit_cost IS NULL OR cost_total IS NULL;

UPDATE public.sales_invoices si
   SET cost_total = COALESCE((
         SELECT SUM(sii.cost_total)
           FROM public.sales_invoice_items sii
          WHERE sii.invoice_id = si.id
       ), 0)
 WHERE si.cost_total IS NULL;

UPDATE public.sales_invoices
   SET profit = (COALESCE(subtotal, 0) - COALESCE(discount, 0)) - COALESCE(cost_total, 0)
 WHERE profit IS NULL;

-- ─── 7) Backfill return-line COGS ────────────────────────────
WITH sale_item_cost AS (
  SELECT invoice_id,
         product_id,
         unit_id,
         CASE
           WHEN SUM(quantity) > 0 THEN SUM(cost_total) / SUM(quantity)
           ELSE 0
         END AS cost_per_unit
    FROM public.sales_invoice_items
   GROUP BY invoice_id, product_id, unit_id
),
sale_return_cost AS (
  SELECT ri.id,
         COALESCE(
           sic.cost_per_unit,
           COALESCE(p.weighted_avg_cost, 0) *
           GREATEST(COALESCE(ri.conversion_factor, 1), 0.0001)
         ) AS unit_cost
    FROM public.return_items ri
    JOIN public.returns r
      ON r.id = ri.return_id
     AND r.tenant_id = ri.tenant_id
    JOIN public.products p
      ON p.id = ri.product_id
     AND p.tenant_id = ri.tenant_id
    LEFT JOIN sale_item_cost sic
      ON sic.invoice_id = r.invoice_id
     AND sic.product_id = ri.product_id
     AND sic.unit_id = ri.unit_id
   WHERE r.type = 'sales_return'
     AND ri.cost IS NULL
)
UPDATE public.return_items ri
   SET cost = src.unit_cost,
       cost_total = src.unit_cost * ri.quantity
  FROM sale_return_cost src
 WHERE ri.id = src.id;

WITH purchase_item_cost AS (
  SELECT invoice_id,
         product_id,
         unit_id,
         CASE
           WHEN SUM(quantity) > 0 THEN SUM(cost * quantity) / SUM(quantity)
           ELSE 0
         END AS cost_per_unit
    FROM public.purchase_invoice_items
   GROUP BY invoice_id, product_id, unit_id
),
purchase_return_cost AS (
  SELECT ri.id,
         COALESCE(
           pic.cost_per_unit,
           COALESCE(p.weighted_avg_cost, 0) *
           GREATEST(COALESCE(ri.conversion_factor, 1), 0.0001)
         ) AS unit_cost
    FROM public.return_items ri
    JOIN public.returns r
      ON r.id = ri.return_id
     AND r.tenant_id = ri.tenant_id
    JOIN public.products p
      ON p.id = ri.product_id
     AND p.tenant_id = ri.tenant_id
    LEFT JOIN purchase_item_cost pic
      ON pic.invoice_id = r.purchase_invoice_id
     AND pic.product_id = ri.product_id
     AND pic.unit_id = ri.unit_id
   WHERE r.type = 'purchase_return'
     AND ri.cost IS NULL
)
UPDATE public.return_items ri
   SET cost = src.unit_cost,
       cost_total = src.unit_cost * ri.quantity
  FROM purchase_return_cost src
 WHERE ri.id = src.id;

-- Free returns without a source invoice use current product average cost.
WITH free_return_cost AS (
  SELECT ri.id,
         COALESCE(p.weighted_avg_cost, 0) *
         GREATEST(COALESCE(ri.conversion_factor, 1), 0.0001) AS unit_cost
    FROM public.return_items ri
    JOIN public.returns r
      ON r.id = ri.return_id
     AND r.tenant_id = ri.tenant_id
    JOIN public.products p
      ON p.id = ri.product_id
     AND p.tenant_id = ri.tenant_id
   WHERE ri.cost IS NULL
)
UPDATE public.return_items ri
   SET cost = src.unit_cost,
       cost_total = src.unit_cost * ri.quantity
  FROM free_return_cost src
 WHERE ri.id = src.id;

UPDATE public.return_items
   SET base_unit_cost = CASE
         WHEN COALESCE(conversion_factor, 0) > 0
           THEN COALESCE(cost, 0) / conversion_factor
         ELSE COALESCE(cost, 0)
       END,
       cost_total = COALESCE(cost_total, COALESCE(cost, 0) * quantity)
 WHERE base_unit_cost IS NULL OR cost_total IS NULL;

UPDATE public.return_items
   SET cost = COALESCE(cost, 0),
       base_unit_cost = COALESCE(base_unit_cost, 0),
       cost_total = COALESCE(cost_total, 0)
 WHERE cost IS NULL OR base_unit_cost IS NULL OR cost_total IS NULL;

UPDATE public.returns r
   SET cost_total = COALESCE((
         SELECT SUM(ri.cost_total)
           FROM public.return_items ri
          WHERE ri.return_id = r.id
       ), 0)
 WHERE r.cost_total IS NULL;

UPDATE public.returns
   SET profit = (COALESCE(subtotal, 0) - COALESCE(discount, 0)) - COALESCE(cost_total, 0)
 WHERE profit IS NULL;

-- ─── 8) Defaults for future rows ─────────────────────────────
ALTER TABLE public.products
  ALTER COLUMN weighted_avg_cost SET DEFAULT 0;

ALTER TABLE public.inventory_log
  ALTER COLUMN base_unit_cost SET DEFAULT 0;

ALTER TABLE public.sales_invoice_items
  ALTER COLUMN cost SET DEFAULT 0,
  ALTER COLUMN base_unit_cost SET DEFAULT 0,
  ALTER COLUMN cost_total SET DEFAULT 0;

ALTER TABLE public.sales_invoices
  ALTER COLUMN cost_total SET DEFAULT 0,
  ALTER COLUMN profit SET DEFAULT 0;

ALTER TABLE public.purchase_invoice_items
  ALTER COLUMN base_unit_cost SET DEFAULT 0;

ALTER TABLE public.return_items
  ALTER COLUMN cost SET DEFAULT 0,
  ALTER COLUMN base_unit_cost SET DEFAULT 0,
  ALTER COLUMN cost_total SET DEFAULT 0;

ALTER TABLE public.returns
  ALTER COLUMN cost_total SET DEFAULT 0,
  ALTER COLUMN profit SET DEFAULT 0;

-- ─── 8.5) Normalize stored precision ─────────────────────────
UPDATE public.products
   SET weighted_avg_cost = ROUND(COALESCE(weighted_avg_cost, 0), 6);

UPDATE public.product_units
   SET cost = ROUND(COALESCE(cost, 0), 6);

UPDATE public.inventory_log
   SET base_unit_cost = ROUND(COALESCE(base_unit_cost, 0), 6),
       total_value = ROUND(COALESCE(total_value, 0), 3);

UPDATE public.sales_invoice_items
   SET cost = ROUND(COALESCE(cost, 0), 6),
       base_unit_cost = ROUND(COALESCE(base_unit_cost, 0), 6),
       cost_total = ROUND(COALESCE(cost_total, 0), 3);

UPDATE public.sales_invoices
   SET cost_total = ROUND(COALESCE(cost_total, 0), 3),
       profit = ROUND(COALESCE(profit, 0), 3);

UPDATE public.return_items
   SET cost = ROUND(COALESCE(cost, 0), 6),
       base_unit_cost = ROUND(COALESCE(base_unit_cost, 0), 6),
       cost_total = ROUND(COALESCE(cost_total, 0), 3);

UPDATE public.returns
   SET cost_total = ROUND(COALESCE(cost_total, 0), 3),
       profit = ROUND(COALESCE(profit, 0), 3);

-- ─── 9) Indexes used by profit reporting ─────────────────────
CREATE INDEX IF NOT EXISTS idx_sales_invoices_profit_tenant_date
  ON public.sales_invoices (tenant_id, date);

CREATE INDEX IF NOT EXISTS idx_sales_invoice_items_profit_invoice
  ON public.sales_invoice_items (invoice_id, product_id, unit_id);

CREATE INDEX IF NOT EXISTS idx_returns_profit_tenant_type_status_date
  ON public.returns (tenant_id, type, status, date);

CREATE INDEX IF NOT EXISTS idx_return_items_profit_return
  ON public.return_items (return_id, product_id, unit_id);

COMMIT;
