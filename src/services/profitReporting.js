// ═══════════════════════════════════════════════════════════
//  src/services/profitReporting.js
//  Single source of truth for gross-profit reporting.
//
//  Revenue = selling price after line and invoice discounts, excluding tax.
//  Returns = approved sales returns, also excluding tax and net of discounts.
//  COGS    = persisted cost snapshots on invoice/return lines.
//  Cancelled invoices are excluded. Period filters are applied consistently
//  to totals, daily/monthly series, and product/category breakdowns.
// ═══════════════════════════════════════════════════════════

const { queryAsUser } = require('../db-rls');

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

const LINE_CTES = `
WITH sales_lines AS (
  SELECT
    sii.product_id,
    sii.total - CASE
      WHEN COALESCE(si.subtotal, 0) > 0
        THEN COALESCE(si.discount, 0) * sii.total / si.subtotal
      ELSE 0
    END AS revenue,
    COALESCE(sii.cost_total, 0) AS cost,
    COALESCE(
      NULLIF(sii.base_quantity, 0),
      sii.quantity * COALESCE(sii.conversion_factor, 1)
    ) AS base_quantity
  FROM sales_invoice_items sii
  JOIN sales_invoices si
    ON si.id = sii.invoice_id
   AND si.tenant_id = sii.tenant_id
  WHERE si.tenant_id = $1
    AND si.status IS DISTINCT FROM 'cancelled'
    AND si.date >= CURRENT_DATE - $2::int
),
return_lines AS (
  SELECT
    ri.product_id,
    ri.total - CASE
      WHEN COALESCE(r.subtotal, 0) > 0
        THEN COALESCE(r.discount, 0) * ri.total / r.subtotal
      ELSE 0
    END AS revenue,
    COALESCE(ri.cost_total, 0) AS cost,
    COALESCE(
      NULLIF(ri.base_quantity, 0),
      ri.quantity * COALESCE(ri.conversion_factor, 1)
    ) AS base_quantity
  FROM return_items ri
  JOIN returns r
    ON r.id = ri.return_id
   AND r.tenant_id = ri.tenant_id
  WHERE r.tenant_id = $1
    AND r.type = 'sales_return'
    AND r.status = 'approved'
    AND r.date >= CURRENT_DATE - $2::int
),
merged_lines AS (
  SELECT product_id, revenue, cost, base_quantity FROM sales_lines
  UNION ALL
  SELECT product_id, -revenue, -cost, -base_quantity FROM return_lines
)
`;

async function getGrossProfitRange(user, tenantId, startDate, endDate) {
  const result = await queryAsUser(
    user,
    `WITH sales AS (
       SELECT
         COALESCE(SUM(subtotal - discount), 0) AS net_sales,
         COALESCE(SUM(cost_total), 0) AS cogs,
         COUNT(*)::int AS orders
       FROM sales_invoices
       WHERE tenant_id = $1
         AND status IS DISTINCT FROM 'cancelled'
         AND date BETWEEN $2::date AND $3::date
     ),
     returns AS (
       SELECT
         COALESCE(SUM(subtotal - discount), 0) AS net_returns,
         COALESCE(SUM(cost_total), 0) AS return_cogs
       FROM returns
       WHERE tenant_id = $1
         AND type = 'sales_return'
         AND status = 'approved'
         AND date BETWEEN $2::date AND $3::date
     )
     SELECT
       COALESCE(sales.net_sales, 0) AS gross_sales,
       COALESCE(returns.net_returns, 0) AS sales_returns,
       COALESCE(sales.net_sales, 0) - COALESCE(returns.net_returns, 0) AS net_sales,
       COALESCE(sales.cogs, 0) AS cogs,
       COALESCE(returns.return_cogs, 0) AS return_cogs,
       COALESCE(sales.cogs, 0) - COALESCE(returns.return_cogs, 0) AS net_cogs,
       (COALESCE(sales.net_sales, 0) - COALESCE(returns.net_returns, 0))
       - (COALESCE(sales.cogs, 0) - COALESCE(returns.return_cogs, 0)) AS gross_profit,
       COALESCE(sales.orders, 0) AS orders
     FROM sales, returns`,
    [tenantId, startDate, endDate]
  );
  const row = result.rows[0] || {};
  return {
    grossSales: num(row.gross_sales),
    salesReturns: num(row.sales_returns),
    netSales: num(row.net_sales),
    cogs: num(row.cogs),
    returnCogs: num(row.return_cogs),
    netCogs: num(row.net_cogs),
    grossProfit: num(row.gross_profit),
    profitMargin:
      num(row.net_sales) > 0
        ? Number(((num(row.gross_profit) / num(row.net_sales)) * 100).toFixed(2))
        : 0,
    orders: num(row.orders),
  };
}

async function getProfitReport({ user, tenantId, days, year }) {
  const [
    totalRes,
    dailyRes,
    monthlyRes,
    productRes,
    categoryRes,
  ] = await Promise.all([
    queryAsUser(
      user,
      `WITH sales AS (
         SELECT
           COALESCE(SUM(subtotal - discount), 0) AS net_sales,
           COALESCE(SUM(cost_total), 0) AS cogs
         FROM sales_invoices
         WHERE tenant_id = $1
           AND status IS DISTINCT FROM 'cancelled'
           AND date >= CURRENT_DATE - $2::int
       ),
       returns AS (
         SELECT
           COALESCE(SUM(subtotal - discount), 0) AS net_returns,
           COALESCE(SUM(cost_total), 0) AS return_cogs
         FROM returns
         WHERE tenant_id = $1
           AND type = 'sales_return'
           AND status = 'approved'
           AND date >= CURRENT_DATE - $2::int
       )
       SELECT
         COALESCE(sales.net_sales, 0) - COALESCE(returns.net_returns, 0) AS revenue,
         COALESCE(sales.cogs, 0) - COALESCE(returns.return_cogs, 0) AS cost
       FROM sales, returns`,
      [tenantId, days]
    ),
    queryAsUser(
      user,
      `WITH sales AS (
         SELECT
           date,
           SUM(subtotal - discount) AS revenue,
           SUM(cost_total) AS cost,
           COUNT(*)::int AS invoices
         FROM sales_invoices
         WHERE tenant_id = $1
           AND status IS DISTINCT FROM 'cancelled'
           AND date >= CURRENT_DATE - $2::int
         GROUP BY date
       ),
       returns AS (
         SELECT
           date,
           SUM(subtotal - discount) AS revenue,
           SUM(cost_total) AS cost
         FROM returns
         WHERE tenant_id = $1
           AND type = 'sales_return'
           AND status = 'approved'
           AND date >= CURRENT_DATE - $2::int
         GROUP BY date
       )
       SELECT
         COALESCE(s.date, r.date) AS date,
         COALESCE(s.revenue, 0) - COALESCE(r.revenue, 0) AS revenue,
         COALESCE(s.cost, 0) - COALESCE(r.cost, 0) AS cost,
         (COALESCE(s.revenue, 0) - COALESCE(r.revenue, 0))
         - (COALESCE(s.cost, 0) - COALESCE(r.cost, 0)) AS profit,
         COALESCE(s.invoices, 0) AS items
       FROM sales s
       FULL OUTER JOIN returns r ON r.date = s.date
       ORDER BY 1`,
      [tenantId, days]
    ),
    queryAsUser(
      user,
      `WITH sales AS (
         SELECT
           to_char(date, 'YYYY-MM') AS month,
           SUM(subtotal - discount) AS revenue,
           SUM(cost_total) AS cost,
           COUNT(*)::int AS invoices
         FROM sales_invoices
         WHERE tenant_id = $1
           AND status IS DISTINCT FROM 'cancelled'
           AND EXTRACT(YEAR FROM date) = $2::int
         GROUP BY 1
       ),
       returns AS (
         SELECT
           to_char(date, 'YYYY-MM') AS month,
           SUM(subtotal - discount) AS revenue,
           SUM(cost_total) AS cost
         FROM returns
         WHERE tenant_id = $1
           AND type = 'sales_return'
           AND status = 'approved'
           AND EXTRACT(YEAR FROM date) = $2::int
         GROUP BY 1
       )
       SELECT
         COALESCE(s.month, r.month) AS month,
         COALESCE(s.revenue, 0) - COALESCE(r.revenue, 0) AS revenue,
         COALESCE(s.cost, 0) - COALESCE(r.cost, 0) AS cost,
         (COALESCE(s.revenue, 0) - COALESCE(r.revenue, 0))
         - (COALESCE(s.cost, 0) - COALESCE(r.cost, 0)) AS profit,
         COALESCE(s.invoices, 0) AS items
       FROM sales s
       FULL OUTER JOIN returns r ON r.month = s.month
       ORDER BY 1`,
      [tenantId, year]
    ),
    queryAsUser(
      user,
      `${LINE_CTES}
       SELECT
         merged.product_id,
         p.name AS product_name,
         cat.name AS category,
         SUM(merged.base_quantity) AS quantity,
         SUM(merged.revenue) AS revenue,
         SUM(merged.cost) AS cost,
         SUM(merged.revenue) - SUM(merged.cost) AS profit
       FROM merged_lines merged
       LEFT JOIN products p ON p.id = merged.product_id
       LEFT JOIN categories cat ON cat.id = p.category_id
       GROUP BY merged.product_id, p.name, cat.name
       ORDER BY profit DESC
       LIMIT 200`,
      [tenantId, days]
    ),
    queryAsUser(
      user,
      `${LINE_CTES}
       SELECT
         COALESCE(cat.name, 'غير مصنف') AS category,
         SUM(merged.base_quantity) AS quantity,
         SUM(merged.revenue) AS revenue,
         SUM(merged.cost) AS cost,
         SUM(merged.revenue) - SUM(merged.cost) AS profit
       FROM merged_lines merged
       LEFT JOIN products p ON p.id = merged.product_id
       LEFT JOIN categories cat ON cat.id = p.category_id
       GROUP BY COALESCE(cat.name, 'غير مصنف')
       ORDER BY profit DESC`,
      [tenantId, days]
    ),
  ]);

  const totalRow = totalRes.rows[0] || {};
  const totalRevenue = num(totalRow.revenue);
  const totalCost = num(totalRow.cost);
  const totalProfit = Number((totalRevenue - totalCost).toFixed(3));

  return {
    total: {
      totalRevenue,
      totalCost,
      totalProfit,
      profitMargin:
        totalRevenue > 0
          ? Number(((totalProfit / totalRevenue) * 100).toFixed(2))
          : 0,
    },
    daily: dailyRes.rows.map((row) => ({
      date: row.date,
      revenue: num(row.revenue),
      cost: num(row.cost),
      profit: num(row.profit),
      items: num(row.items),
    })),
    monthly: monthlyRes.rows.map((row) => ({
      month: row.month,
      revenue: num(row.revenue),
      cost: num(row.cost),
      profit: num(row.profit),
      items: num(row.items),
    })),
    byProduct: productRes.rows.map((row) => ({
      product_id: row.product_id,
      product_name: row.product_name,
      category: row.category,
      quantity: num(row.quantity),
      revenue: num(row.revenue),
      cost: num(row.cost),
      profit: num(row.profit),
    })),
    byCategory: categoryRes.rows.map((row) => ({
      category: row.category,
      quantity: num(row.quantity),
      revenue: num(row.revenue),
      cost: num(row.cost),
      profit: num(row.profit),
    })),
  };
}

module.exports = {
  getGrossProfitRange,
  getProfitReport,
};
