// ═══════════════════════════════════════════════
//  src/routes/reports.js
//  تقارير مجمّعة للمرتجعات والفواتير
//  ✅ تعمل عبر RLS (queryAsUser) + فلترة المستأجر
// ═══════════════════════════════════════════════

const express = require('express');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { requirePermission } = require('../middleware/permissions');
const { resolveReportRange } = require('../utils/reportDateRange');

const router = express.Router();

// ─── Helpers ───
function requireUser(req, res) {
  const user = req.user;
  if (!user?.sub) {
    res.status(401).json({ ok: false, error: 'authentication_required' });
    return null;
  }
  if (!user.tenant_id) {
    res.status(400).json({ ok: false, error: 'tenant_required' });
    return null;
  }
  return user;
}

function parseDays(value, fallback = 30) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(365, Math.max(1, n));
}

function parseYear(value) {
  const n = parseInt(value, 10);
  const now = new Date().getFullYear();
  if (!Number.isFinite(n)) return now;
  return Math.min(2100, Math.max(2000, n));
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// ═══════════════════════════════════════════════
//  GET /api/reports/returns
//  { stats, returns, monthly, reasons }
// ═══════════════════════════════════════════════
router.get('/returns', optionalAuth, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  const tenantId = user.tenant_id;
  const days = parseDays(req.query.days);
  const year = parseYear(req.query.year);

  try {
    const periodSql = `tenant_id = $1 AND date >= CURRENT_DATE - $2::int`;

    const [statsRes, statusRes, reasonsRes, listRes, monthlyRes] = await Promise.all([
      queryAsUser(
        user,
        `SELECT
           COUNT(*)::int AS total,
           COALESCE(SUM(total), 0) AS total_value,
           COUNT(*) FILTER (WHERE type = 'sales_return')::int AS sales_count,
           COALESCE(SUM(total) FILTER (WHERE type = 'sales_return'), 0) AS sales_total,
           COUNT(*) FILTER (WHERE type = 'purchase_return')::int AS purchase_count,
           COALESCE(SUM(total) FILTER (WHERE type = 'purchase_return'), 0) AS purchase_total
         FROM returns
         WHERE ${periodSql}`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT status, COUNT(*)::int AS count, COALESCE(SUM(total), 0) AS total
         FROM returns
         WHERE ${periodSql}
         GROUP BY status`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT reason,
                COUNT(*)::int AS count,
                COALESCE(SUM(total), 0) AS total,
                COUNT(*) FILTER (WHERE type = 'sales_return')::int AS sales_count,
                COUNT(*) FILTER (WHERE type = 'purchase_return')::int AS purchase_count
         FROM returns
         WHERE ${periodSql}
         GROUP BY reason
         ORDER BY count DESC`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT return_number, type, customer_name, supplier_name,
                total, reason, status, date
         FROM returns
         WHERE ${periodSql}
         ORDER BY date DESC, created_at DESC
         LIMIT 500`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT to_char(date, 'YYYY-MM') AS month,
                COUNT(*)::int AS count,
                COALESCE(SUM(total), 0) AS total,
                COUNT(*) FILTER (WHERE type = 'sales_return')::int AS sales_return,
                COUNT(*) FILTER (WHERE type = 'purchase_return')::int AS purchase_return
         FROM returns
         WHERE tenant_id = $1 AND EXTRACT(YEAR FROM date) = $2::int
         GROUP BY 1
         ORDER BY 1`,
        [tenantId, year]
      ),
    ]);

    const s = statsRes.rows[0] || {};
    const byStatus = {};
    for (const row of statusRes.rows) {
      byStatus[row.status || 'unknown'] = { count: row.count, total: num(row.total) };
    }

    const reasons = {};
    for (const row of reasonsRes.rows) {
      const key = row.reason || 'غير محدد';
      reasons[key] = { count: row.count, total: num(row.total) };
    }

    res.json({
      ok: true,
      stats: {
        total: s.total || 0,
        totalValue: num(s.total_value),
        byType: {
          sales_return: { count: s.sales_count || 0, total: num(s.sales_total) },
          purchase_return: { count: s.purchase_count || 0, total: num(s.purchase_total) },
        },
        byStatus,
        reasons,
      },
      returns: listRes.rows.map((r) => ({
        ...r,
        total: num(r.total),
      })),
      monthly: monthlyRes.rows.map((m) => ({
        month: m.month,
        count: m.count,
        total: num(m.total),
        salesReturn: m.sales_return,
        purchaseReturn: m.purchase_return,
      })),
      reasons: reasonsRes.rows.map((r) => ({
        reason: r.reason || 'غير محدد',
        count: r.count,
        total: num(r.total),
        salesReturnCount: r.sales_count,
        purchaseReturnCount: r.purchase_count,
      })),
    });
  } catch (err) {
    console.error('GET /reports/returns error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/reports/invoices?type=sales|purchase
//  { stats, invoices, monthly }
// ═══════════════════════════════════════════════
router.get('/invoices', optionalAuth, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  const type = req.query.type === 'purchase' ? 'purchase' : 'sales';
  const isPurchase = type === 'purchase';
  const table = isPurchase ? 'purchase_invoices' : 'sales_invoices';
  const itemsTable = isPurchase ? 'purchase_invoice_items' : 'sales_invoice_items';
  const party = isPurchase ? 'supplier_name' : 'customer_name';

  const tenantId = user.tenant_id;
  const days = parseDays(req.query.days);
  const year = parseYear(req.query.year);

  try {
    const periodSql = `tenant_id = $1 AND date >= CURRENT_DATE - $2::int`;

    const [statsRes, statusRes, listRes, monthlyRes] = await Promise.all([
      queryAsUser(
        user,
        `SELECT COUNT(*)::int AS total,
                COALESCE(SUM(total), 0) AS total_value,
                COALESCE(SUM(paid), 0) AS total_paid,
                COALESCE(SUM(remaining), 0) AS total_remaining
         FROM ${table}
         WHERE ${periodSql}`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT status, COUNT(*)::int AS count,
                COALESCE(SUM(total), 0) AS total,
                COALESCE(SUM(paid), 0) AS paid,
                COALESCE(SUM(remaining), 0) AS remaining
         FROM ${table}
         WHERE ${periodSql}
         GROUP BY status`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT i.invoice_number, i.${party} AS party_name,
                i.total, i.paid, i.remaining, i.status, i.date,
                COALESCE(x.items_count, 0)::int AS items_count
         FROM ${table} i
         LEFT JOIN (
           SELECT invoice_id, COUNT(*)::int AS items_count
           FROM ${itemsTable}
           WHERE tenant_id = $1
           GROUP BY invoice_id
         ) x ON x.invoice_id = i.id
         WHERE i.tenant_id = $1
           AND i.date >= CURRENT_DATE - $2::int
         ORDER BY i.date DESC, i.created_at DESC
         LIMIT 500`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT to_char(date, 'YYYY-MM') AS month,
                COUNT(*)::int AS count,
                COALESCE(SUM(total), 0) AS total,
                COALESCE(SUM(paid), 0) AS paid,
                COALESCE(SUM(remaining), 0) AS remaining
         FROM ${table}
         WHERE tenant_id = $1 AND EXTRACT(YEAR FROM date) = $2::int
         GROUP BY 1
         ORDER BY 1`,
        [tenantId, year]
      ),
    ]);

    const s = statsRes.rows[0] || {};
    const byStatus = {};
    for (const row of statusRes.rows) {
      byStatus[row.status || 'unknown'] = {
        count: row.count,
        total: num(row.total),
        paid: num(row.paid),
        remaining: num(row.remaining),
      };
    }

    res.json({
      ok: true,
      type,
      stats: {
        total: s.total || 0,
        totalValue: num(s.total_value),
        totalPaid: num(s.total_paid),
        totalRemaining: num(s.total_remaining),
        byStatus,
        byMonth: monthlyRes.rows.map((m) => ({
          month: m.month,
          count: m.count,
          total: num(m.total),
          paid: num(m.paid),
          remaining: num(m.remaining),
        })),
      },
      invoices: listRes.rows.map((r) => ({
        ...r,
        total: num(r.total),
        paid: num(r.paid),
        remaining: num(r.remaining),
      })),
      monthly: monthlyRes.rows.map((m) => ({
        month: m.month,
        count: m.count,
        total: num(m.total),
        paid: num(m.paid),
        remaining: num(m.remaining),
      })),
    });
  } catch (err) {
    console.error('GET /reports/invoices error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/reports/customers
//  { stats, customers, newCustomers, regions }
// ═══════════════════════════════════════════════
router.get('/customers', optionalAuth, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  const tenantId = user.tenant_id;
  const days = parseDays(req.query.days);

  try {
    const [statsRes, listRes, newRes, regionsRes] = await Promise.all([
      queryAsUser(
        user,
        `SELECT
           (SELECT COUNT(*)::int FROM customers WHERE tenant_id = $1) AS total_customers,
           COUNT(DISTINCT i.customer_id)::int AS active_customers,
           COALESCE(SUM(i.total), 0) AS total_revenue,
           COALESCE(SUM(i.paid), 0) AS total_paid,
           COALESCE(SUM(i.remaining), 0) AS total_remaining,
           COUNT(i.id)::int AS invoices_count
         FROM sales_invoices i
         WHERE i.tenant_id = $1 AND i.date >= CURRENT_DATE - $2::int`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT c.id, c.full_name, c.phone,
                COUNT(i.id)::int AS invoice_count,
                COALESCE(SUM(i.total), 0) AS total_spent,
                COALESCE(AVG(i.total), 0) AS average_invoice,
                MAX(i.date) AS last_purchase
         FROM customers c
         JOIN sales_invoices i
           ON i.customer_id = c.id AND i.tenant_id = c.tenant_id
         WHERE c.tenant_id = $1
         GROUP BY c.id
         ORDER BY total_spent DESC
         LIMIT 500`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `SELECT c.id, c.full_name, c.phone, c.created_at,
                0::int AS invoice_count,
                0::numeric AS total_spent,
                0::numeric AS average_invoice,
                NULL::date AS last_purchase
         FROM customers c
         WHERE c.tenant_id = $1
           AND c.created_at >= NOW() - ($2::int || ' days')::interval
         ORDER BY c.created_at DESC
         LIMIT 200`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `SELECT COALESCE(
                  NULLIF(TRIM(r.name), ''),
                  NULLIF(TRIM(c.address), ''),
                  'غير محدد'
                ) AS region,
                COUNT(*)::int AS count
         FROM customers c
         LEFT JOIN regions r ON r.id = c.region_id
         WHERE c.tenant_id = $1
         GROUP BY 1
         ORDER BY count DESC
         LIMIT 20`,
        [tenantId]
      ),
    ]);

    const s = statsRes.rows[0] || {};
    const totalRevenue = num(s.total_revenue);
    const activeCustomers = s.active_customers || 0;

    res.json({
      ok: true,
      stats: {
        totalCustomers: s.total_customers || 0,
        activeCustomers,
        customerCount: s.total_customers || 0,
        totalRevenue,
        totalPaid: num(s.total_paid),
        totalRemaining: num(s.total_remaining),
        invoicesCount: s.invoices_count || 0,
        avgSpending:
          activeCustomers > 0 ? Number((totalRevenue / activeCustomers).toFixed(3)) : 0,
      },
      customers: listRes.rows.map((c) => ({
        ...c,
        total_spent: num(c.total_spent),
        average_invoice: num(c.average_invoice),
      })),
      newCustomers: newRes.rows.map((c) => ({
        ...c,
        total_spent: num(c.total_spent),
        average_invoice: num(c.average_invoice),
      })),
      regions: regionsRes.rows,
    });
  } catch (err) {
    console.error('GET /reports/customers error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/reports/aging
//  تقرير أعمار الديون (0–30 / 31–60 / أكثر من 60)
//  ?bucket=0_30|31_60|61_plus لجلب عملاء الشريحة
// ═══════════════════════════════════════════════
router.get('/aging', optionalAuth, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  const tenantId = user.tenant_id;
  const bucket = String(req.query.bucket || '').trim();
  const bucketConditions = {
    '0_30': 'a.age_days >= 0 AND a.age_days <= 30',
    '31_60': 'a.age_days >= 31 AND a.age_days <= 60',
    '61_plus': 'a.age_days > 60',
  };

  if (bucket && !bucketConditions[bucket]) {
    return res.status(400).json({ ok: false, error: 'invalid_bucket' });
  }

  try {
    const summaryRes = await queryAsUser(
      user,
      `WITH aged AS (
         SELECT si.id, si.customer_id, si.customer_name, si.remaining,
                GREATEST(0, (CURRENT_DATE - si.date))::int AS age_days
         FROM sales_invoices si
         WHERE si.tenant_id = $1
           AND si.status <> 'cancelled'
           AND si.remaining > 0
       ),
       keyed AS (
         SELECT aged.*,
                COALESCE(
                  aged.customer_id::text,
                  'name:' || COALESCE(
                    NULLIF(TRIM(aged.customer_name), ''),
                    'invoice:' || aged.id::text
                  )
                ) AS customer_key,
                CASE
                  WHEN aged.age_days <= 30 THEN '0_30'
                  WHEN aged.age_days <= 60 THEN '31_60'
                  ELSE '61_plus'
                END AS bucket
         FROM aged
       )
       SELECT bucket,
              COALESCE(SUM(remaining), 0) AS amount,
              COUNT(*)::int AS invoices,
              COUNT(DISTINCT customer_key)::int AS customers,
              COALESCE(MAX(CURRENT_DATE::text), CURRENT_DATE::text) AS as_of
       FROM keyed
       GROUP BY GROUPING SETS ((bucket), ())`,
      [tenantId]
    );

    const byKey = {};
    let asOf = null;
    let totalRow = null;

    summaryRes.rows.forEach((row) => {
      if (row.as_of && !asOf) asOf = row.as_of;
      if (row.bucket) byKey[row.bucket] = row;
      else totalRow = row;
    });

    const buckets = ['0_30', '31_60', '61_plus'].map((key) => {
      const row = byKey[key] || {};
      return {
        key,
        amount: num(row.amount),
        invoices: row.invoices || 0,
        customers: row.customers || 0,
      };
    });

    const total = {
      amount: num(totalRow?.amount),
      invoices: totalRow?.invoices || 0,
      customers: totalRow?.customers || 0,
    };

    let customers = null;

    if (bucket) {
      const customersRes = await queryAsUser(
        user,
        `WITH aged AS (
           SELECT si.id, si.customer_id, si.customer_name, si.customer_phone,
                  si.remaining, si.date,
                  GREATEST(0, (CURRENT_DATE - si.date))::int AS age_days
           FROM sales_invoices si
           WHERE si.tenant_id = $1
             AND si.status <> 'cancelled'
             AND si.remaining > 0
         )
         SELECT
           COALESCE(
             a.customer_id::text,
             'name:' || COALESCE(
               NULLIF(TRIM(a.customer_name), ''),
               'invoice:' || a.id::text
             )
           ) AS customer_key,
           MAX(a.customer_id::text) AS customer_id,
           COALESCE(c.full_name, MAX(NULLIF(TRIM(a.customer_name), '')), '') AS customer_name,
           COALESCE(c.phone, MAX(a.customer_phone)) AS customer_phone,
           c.credit_limit,
           c.balance AS customer_balance,
           COALESCE(SUM(a.remaining), 0) AS amount,
           COUNT(*)::int AS invoices,
           MIN(a.date) AS oldest_invoice_date,
           MAX(a.age_days)::int AS max_age_days
         FROM aged a
         LEFT JOIN customers c
           ON c.id = a.customer_id
          AND c.tenant_id = $1
         WHERE ${bucketConditions[bucket]}
         GROUP BY 1, c.full_name, c.phone, c.credit_limit, c.balance
         ORDER BY amount DESC`,
        [tenantId]
      );

      customers = customersRes.rows.map((row) => ({
        bucket,
        customer_id: row.customer_id || null,
        customer_key: row.customer_key,
        customer_name: row.customer_name || '',
        customer_phone: row.customer_phone || null,
        amount: num(row.amount),
        invoices: row.invoices || 0,
        oldest_invoice_date: row.oldest_invoice_date,
        max_age_days: row.max_age_days || 0,
        credit_limit: row.credit_limit === null ? null : num(row.credit_limit),
        customer_balance:
          row.customer_balance === null ? null : num(row.customer_balance),
      }));
    }

    res.json({
      ok: true,
      as_of: asOf,
      buckets,
      total,
      ...(bucket ? { bucket, customers } : {}),
    });
  } catch (err) {
    console.error('GET /reports/aging error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/reports/profit
//  { total, daily, monthly, byProduct, byCategory }
// ═══════════════════════════════════════════════
router.get('/profit', optionalAuth, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  const tenantId = user.tenant_id;
  const days = parseDays(req.query.days);
  const year = parseYear(req.query.year);

  try {
    const [totalRes, dailyRes, monthlyRes, productRes, categoryRes] = await Promise.all([
      queryAsUser(
        user,
        `SELECT
           COALESCE((SELECT SUM(total) FROM sales_invoices
             WHERE tenant_id = $1 AND date >= CURRENT_DATE - $2::int), 0) AS revenue,
           COALESCE((SELECT SUM(ABS(change_amount) * unit_cost) FROM inventory_log
             WHERE tenant_id = $1 AND entry_type = 'sale'
               AND date >= CURRENT_DATE - $2::int), 0) AS cost`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `WITH rev AS (
           SELECT date, SUM(total) AS revenue, COUNT(*)::int AS items
           FROM sales_invoices
           WHERE tenant_id = $1 AND date >= CURRENT_DATE - $2::int
           GROUP BY date
         ), cst AS (
           SELECT date, SUM(ABS(change_amount) * unit_cost) AS cost
           FROM inventory_log
           WHERE tenant_id = $1 AND entry_type = 'sale'
             AND date >= CURRENT_DATE - $2::int
           GROUP BY date
         )
         SELECT COALESCE(r.date, c.date) AS date,
                COALESCE(r.revenue, 0) AS revenue,
                COALESCE(c.cost, 0) AS cost,
                COALESCE(r.revenue, 0) - COALESCE(c.cost, 0) AS profit,
                COALESCE(r.items, 0) AS items
         FROM rev r
         FULL OUTER JOIN cst c ON c.date = r.date
         ORDER BY 1`,
        [tenantId, days]
      ),
      queryAsUser(
        user,
        `WITH rev AS (
           SELECT to_char(date, 'YYYY-MM') AS month, SUM(total) AS revenue, COUNT(*)::int AS items
           FROM sales_invoices
           WHERE tenant_id = $1 AND EXTRACT(YEAR FROM date) = $2::int
           GROUP BY 1
         ), cst AS (
           SELECT to_char(date, 'YYYY-MM') AS month, SUM(ABS(change_amount) * unit_cost) AS cost
           FROM inventory_log
           WHERE tenant_id = $1 AND entry_type = 'sale'
             AND EXTRACT(YEAR FROM date) = $2::int
           GROUP BY 1
         )
         SELECT COALESCE(r.month, c.month) AS month,
                COALESCE(r.revenue, 0) AS revenue,
                COALESCE(c.cost, 0) AS cost,
                COALESCE(r.revenue, 0) - COALESCE(c.cost, 0) AS profit,
                COALESCE(r.items, 0) AS items
         FROM rev r
         FULL OUTER JOIN cst c ON c.month = r.month
         ORDER BY 1`,
        [tenantId, year]
      ),
      queryAsUser(
        user,
        `WITH rev AS (
           SELECT product_id,
                   SUM(total) AS revenue,
                   SUM(quantity * COALESCE((
                     SELECT pu.conversion_factor
                       FROM product_units pu
                      WHERE pu.product_id = sales_invoice_items.product_id
                        AND pu.unit_id = sales_invoice_items.unit_id
                        AND pu.tenant_id = sales_invoice_items.tenant_id
                      LIMIT 1
                   ), 1)) AS quantity
           FROM sales_invoice_items
           WHERE tenant_id = $1
           GROUP BY product_id
         ), cst AS (
           SELECT product_id, SUM(ABS(change_amount) * unit_cost) AS cost
           FROM inventory_log
           WHERE tenant_id = $1 AND entry_type = 'sale'
           GROUP BY product_id
         )
         SELECT COALESCE(r.product_id, c.product_id) AS product_id,
                p.name AS product_name,
                cat.name AS category,
                COALESCE(r.quantity, 0) AS quantity,
                COALESCE(r.revenue, 0) AS revenue,
                COALESCE(c.cost, 0) AS cost,
                COALESCE(r.revenue, 0) - COALESCE(c.cost, 0) AS profit
         FROM rev r
         FULL OUTER JOIN cst c ON c.product_id = r.product_id
         LEFT JOIN products p ON p.id = COALESCE(r.product_id, c.product_id)
         LEFT JOIN categories cat ON cat.id = p.category_id
         ORDER BY profit DESC
         LIMIT 200`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `WITH prod AS (
           SELECT p.id, COALESCE(cat.name, 'غير مصنف') AS category
           FROM products p
           LEFT JOIN categories cat ON cat.id = p.category_id
           WHERE p.tenant_id = $1
         ), rev AS (
           SELECT product_id,
                   SUM(total) AS revenue,
                   SUM(quantity * COALESCE((
                     SELECT pu.conversion_factor
                       FROM product_units pu
                      WHERE pu.product_id = sales_invoice_items.product_id
                        AND pu.unit_id = sales_invoice_items.unit_id
                        AND pu.tenant_id = sales_invoice_items.tenant_id
                      LIMIT 1
                   ), 1)) AS quantity
           FROM sales_invoice_items
           WHERE tenant_id = $1
           GROUP BY product_id
         ), cst AS (
           SELECT product_id, SUM(ABS(change_amount) * unit_cost) AS cost
           FROM inventory_log
           WHERE tenant_id = $1 AND entry_type = 'sale'
           GROUP BY product_id
         ), agg AS (
           SELECT prod.category,
                  COALESCE(rev.revenue, 0) AS revenue,
                  COALESCE(cst.cost, 0) AS cost,
                  COALESCE(rev.quantity, 0) AS quantity
           FROM prod
           LEFT JOIN rev ON rev.product_id = prod.id
           LEFT JOIN cst ON cst.product_id = prod.id
         )
         SELECT category,
                SUM(revenue) AS revenue,
                SUM(cost) AS cost,
                SUM(revenue) - SUM(cost) AS profit,
                SUM(quantity) AS quantity
         FROM agg
         GROUP BY category
         ORDER BY profit DESC`,
        [tenantId]
      ),
    ]);

    const t = totalRes.rows[0] || {};
    const revenue = num(t.revenue);
    const cost = num(t.cost);
    const profit = Number((revenue - cost).toFixed(3));

    res.json({
      ok: true,
      total: {
        totalRevenue: revenue,
        totalCost: cost,
        totalProfit: profit,
        profitMargin: revenue > 0 ? Number(((profit / revenue) * 100).toFixed(2)) : 0,
      },
      daily: dailyRes.rows.map((r) => ({
        date: r.date,
        revenue: num(r.revenue),
        cost: num(r.cost),
        profit: num(r.profit),
        items: r.items,
      })),
      monthly: monthlyRes.rows.map((r) => ({
        month: r.month,
        revenue: num(r.revenue),
        cost: num(r.cost),
        profit: num(r.profit),
        items: r.items,
      })),
      byProduct: productRes.rows.map((r) => ({
        product_id: r.product_id,
        product_name: r.product_name,
        category: r.category,
        quantity: num(r.quantity),
        revenue: num(r.revenue),
        cost: num(r.cost),
        profit: num(r.profit),
      })),
      byCategory: categoryRes.rows.map((r) => ({
        category: r.category,
        revenue: num(r.revenue),
        cost: num(r.cost),
        profit: num(r.profit),
        quantity: num(r.quantity),
      })),
    });
  } catch (err) {
    console.error('GET /reports/profit error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/reports/advanced
//  Real advanced report aggregates for Store:
//  - Only non-cancelled sales invoices count as revenue/orders.
//  - Cost comes from inventory_log sale movements joined to the invoice.
//  - Returns count approved sales returns only.
//  - Range is inclusive; previous range has the same length.
// ═══════════════════════════════════════════════
router.get('/advanced', optionalAuth, requirePermission('advanced_reports'), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  const range = resolveReportRange(req.query);
  if (!range) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_date_range',
      message: 'Provide start_date and end_date as YYYY-MM-DD (max 366 days), or days (1..365).',
    });
  }

  const tenantId = user.tenant_id;
  const {
    startDate,
    endDate,
    previousStartDate,
    previousEndDate,
    days,
  } = range;

  try {
    const [
      salesRes,
      costRes,
      returnsRes,
      customersRes,
      stockRes,
      dailyRes,
    ] = await Promise.all([
      queryAsUser(
        user,
        `SELECT
           COALESCE(SUM(si.total) FILTER (
             WHERE si.date BETWEEN $2::date AND $3::date
               AND si.status IS DISTINCT FROM 'cancelled'
           ), 0) AS current_revenue,
           COUNT(*) FILTER (
             WHERE si.date BETWEEN $2::date AND $3::date
               AND si.status IS DISTINCT FROM 'cancelled'
           )::int AS current_orders,
           COUNT(DISTINCT si.customer_id) FILTER (
             WHERE si.date BETWEEN $2::date AND $3::date
               AND si.status IS DISTINCT FROM 'cancelled'
           )::int AS current_active_customers,
           COALESCE(SUM(si.total) FILTER (
             WHERE si.date BETWEEN $4::date AND $5::date
               AND si.status IS DISTINCT FROM 'cancelled'
           ), 0) AS previous_revenue,
           COUNT(*) FILTER (
             WHERE si.date BETWEEN $4::date AND $5::date
               AND si.status IS DISTINCT FROM 'cancelled'
           )::int AS previous_orders,
           COUNT(DISTINCT si.customer_id) FILTER (
             WHERE si.date BETWEEN $4::date AND $5::date
               AND si.status IS DISTINCT FROM 'cancelled'
           )::int AS previous_active_customers
         FROM sales_invoices si
         WHERE si.tenant_id = $1
           AND (
             (si.date BETWEEN $2::date AND $3::date)
             OR (si.date BETWEEN $4::date AND $5::date)
           )`,
        [tenantId, startDate, endDate, previousStartDate, previousEndDate]
      ),
      queryAsUser(
        user,
        `SELECT
           COALESCE(SUM(ABS(il.change_amount) * COALESCE(il.unit_cost, 0)) FILTER (
             WHERE il.date BETWEEN $2::date AND $3::date
               AND si.status IS DISTINCT FROM 'cancelled'
           ), 0) AS current_cost,
           COALESCE(SUM(ABS(il.change_amount) * COALESCE(il.unit_cost, 0)) FILTER (
             WHERE il.date BETWEEN $4::date AND $5::date
               AND si.status IS DISTINCT FROM 'cancelled'
           ), 0) AS previous_cost
         FROM inventory_log il
         JOIN sales_invoices si
           ON si.id = il.reference_id
          AND si.tenant_id = il.tenant_id
         WHERE il.tenant_id = $1
           AND il.entry_type = 'sale'
           AND (
             (il.date BETWEEN $2::date AND $3::date)
             OR (il.date BETWEEN $4::date AND $5::date)
           )`,
        [tenantId, startDate, endDate, previousStartDate, previousEndDate]
      ),
      queryAsUser(
        user,
        `SELECT
           COUNT(*) FILTER (
             WHERE r.date BETWEEN $2::date AND $3::date
               AND r.type = 'sales_return'
               AND r.status = 'approved'
           )::int AS current_returns,
           COALESCE(SUM(r.total) FILTER (
             WHERE r.date BETWEEN $2::date AND $3::date
               AND r.type = 'sales_return'
               AND r.status = 'approved'
           ), 0) AS current_returns_value,
           COUNT(*) FILTER (
             WHERE r.date BETWEEN $4::date AND $5::date
               AND r.type = 'sales_return'
               AND r.status = 'approved'
           )::int AS previous_returns,
           COALESCE(SUM(r.total) FILTER (
             WHERE r.date BETWEEN $4::date AND $5::date
               AND r.type = 'sales_return'
               AND r.status = 'approved'
           ), 0) AS previous_returns_value
         FROM returns r
         WHERE r.tenant_id = $1
           AND (
             (r.date BETWEEN $2::date AND $3::date)
             OR (r.date BETWEEN $4::date AND $5::date)
           )`,
        [tenantId, startDate, endDate, previousStartDate, previousEndDate]
      ),
      queryAsUser(
        user,
        `SELECT
           (SELECT COUNT(*)::int
              FROM customers c2
             WHERE c2.tenant_id = $1
               AND c2.deleted_at IS NULL
               AND COALESCE(c2.is_active, true)) AS total_customers,
           COUNT(*) FILTER (
             WHERE c.deleted_at IS NULL
               AND COALESCE(c.is_active, true)
               AND c.created_at >= $2::date
               AND c.created_at < ($3::date + INTERVAL '1 day')
           )::int AS current_new_customers,
           COUNT(*) FILTER (
             WHERE c.deleted_at IS NULL
               AND COALESCE(c.is_active, true)
               AND c.created_at >= $4::date
               AND c.created_at < ($5::date + INTERVAL '1 day')
           )::int AS previous_new_customers
         FROM customers c
         WHERE c.tenant_id = $1`,
        [tenantId, startDate, endDate, previousStartDate, previousEndDate]
      ),
      queryAsUser(
        user,
        `SELECT
           COUNT(*)::int AS stock_lines,
           COUNT(*) FILTER (
             WHERE COALESCE(s.quantity, 0) > 0
               AND (COALESCE(s.min_quantity, 0) <= 0
                    OR COALESCE(s.quantity, 0) > COALESCE(s.min_quantity, 0))
           )::int AS available_stock,
           COUNT(*) FILTER (
             WHERE COALESCE(s.quantity, 0) > 0
               AND COALESCE(s.min_quantity, 0) > 0
               AND COALESCE(s.quantity, 0) <= COALESCE(s.min_quantity, 0)
           )::int AS low_stock,
           COUNT(*) FILTER (
             WHERE COALESCE(s.quantity, 0) <= 0
           )::int AS out_of_stock
         FROM stock s
         WHERE s.tenant_id = $1`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `WITH days AS (
           SELECT generate_series($2::date, $3::date, '1 day')::date AS date
         )
         SELECT
           to_char(d.date, 'YYYY-MM-DD') AS date,
           COALESCE(SUM(si.total) FILTER (
             WHERE si.status IS DISTINCT FROM 'cancelled'
           ), 0) AS revenue,
           COUNT(si.id) FILTER (
             WHERE si.status IS DISTINCT FROM 'cancelled'
           )::int AS orders
         FROM days d
         LEFT JOIN sales_invoices si
           ON si.tenant_id = $1
          AND si.date = d.date
         GROUP BY d.date
         ORDER BY d.date`,
        [tenantId, startDate, endDate]
      ),
    ]);

    const s = salesRes.rows[0] || {};
    const c = costRes.rows[0] || {};
    const r = returnsRes.rows[0] || {};
    const cust = customersRes.rows[0] || {};
    const stock = stockRes.rows[0] || {};

    const totalRevenue = num(s.current_revenue);
    const previousRevenue = num(s.previous_revenue);
    const totalCost = num(c.current_cost);
    const previousCost = num(c.previous_cost);
    const totalProfit = Number((totalRevenue - totalCost).toFixed(3));
    const previousProfit = Number((previousRevenue - previousCost).toFixed(3));

    res.json({
      ok: true,
      basis: {
        revenue: 'non_cancelled_sales_invoices',
        cost: 'inventory_log_sale_entries_excluding_cancelled_invoices',
        returns: 'approved_sales_returns_only',
        activeCustomers: 'distinct_customers_with_non_cancelled_invoices',
        stock: 'stock_rows',
      },
      period: {
        startDate,
        endDate,
        previousStartDate,
        previousEndDate,
        days,
      },
      stats: {
        totalRevenue,
        totalOrders: num(s.current_orders),
        totalCustomers: num(cust.total_customers),
        activeCustomers: num(s.current_active_customers),
        newCustomers: num(cust.current_new_customers),
        totalReturns: num(r.current_returns),
        totalReturnsValue: num(r.current_returns_value),
        totalCost,
        totalProfit,
        profitMargin:
          totalRevenue > 0
            ? Number(((totalProfit / totalRevenue) * 100).toFixed(2))
            : 0,
        availableStock: num(stock.available_stock),
        lowStock: num(stock.low_stock),
        outOfStock: num(stock.out_of_stock),
        stockLines: num(stock.stock_lines),
        previous: {
          totalRevenue: previousRevenue,
          totalOrders: num(s.previous_orders),
          activeCustomers: num(s.previous_active_customers),
          newCustomers: num(cust.previous_new_customers),
          totalReturns: num(r.previous_returns),
          totalReturnsValue: num(r.previous_returns_value),
          totalCost: previousCost,
          totalProfit: previousProfit,
        },
      },
      sales: dailyRes.rows.map((row) => ({
        date: row.date,
        revenue: num(row.revenue),
        orders: num(row.orders),
      })),
    });
  } catch (err) {
    console.error('GET /reports/advanced error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;

