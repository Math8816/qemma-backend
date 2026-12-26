// src/routes/pharmacy/dashboard.js
// Live pharmacy overview using shared sales invoices and pharmacy batches.

const express = require('express');
const { queryAsUser } = require('../../db-rls');
const { requirePermission } = require('../../middleware/permissions');

const router = express.Router();

const EXPIRY_WINDOW_DAYS = 30;

// GET /api/pharmacy/dashboard
router.get('/', requirePermission('dashboard'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;

    const [salesResult, batchResult, previewResult] = await Promise.all([
      queryAsUser(
        user,
        `SELECT
           COUNT(*)::int AS invoices_count,
           COALESCE(SUM(total), 0)::float8 AS sales_total
         FROM sales_invoices
         WHERE tenant_id = $1
           AND date = CURRENT_DATE
           AND status NOT IN ('cancelled', 'voided')`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `SELECT
           COUNT(*) FILTER (
             WHERE quantity_base > 0 AND expiry_date < CURRENT_DATE
           )::int AS expired_batches,
           COUNT(*) FILTER (
             WHERE quantity_base > 0
               AND expiry_date >= CURRENT_DATE
               AND expiry_date <= CURRENT_DATE + ($2 || ' days')::interval
           )::int AS expiring_batches,
           COALESCE(SUM(quantity_base), 0)::float8 AS total_quantity
         FROM product_batches
         WHERE tenant_id = $1`,
        [tenantId, EXPIRY_WINDOW_DAYS]
      ),
      queryAsUser(
        user,
        `SELECT
           pb.id,
           pb.product_id,
           p.name AS product_name,
           pb.batch_number,
           pb.expiry_date,
           pb.quantity_base::float8 AS quantity_base,
           (pb.expiry_date - CURRENT_DATE)::int AS days_to_expiry
         FROM product_batches pb
         JOIN products p
           ON p.id = pb.product_id AND p.tenant_id = pb.tenant_id
         WHERE pb.tenant_id = $1
           AND pb.quantity_base > 0
           AND pb.expiry_date <= CURRENT_DATE + ($2 || ' days')::interval
         ORDER BY pb.expiry_date ASC, pb.created_at ASC
         LIMIT 10`,
        [tenantId, EXPIRY_WINDOW_DAYS]
      ),
    ]);

    return res.json({
      ok: true,
      data: {
        sales_today: {
          total: Number(salesResult.rows[0]?.sales_total) || 0,
          invoices: Number(salesResult.rows[0]?.invoices_count) || 0,
        },
        batches: {
          expired: Number(batchResult.rows[0]?.expired_batches) || 0,
          expiring_soon: Number(batchResult.rows[0]?.expiring_batches) || 0,
          total_quantity: Number(batchResult.rows[0]?.total_quantity) || 0,
          expiry_window_days: EXPIRY_WINDOW_DAYS,
        },
        expiring_preview: previewResult.rows,
      },
    });
  } catch (err) {
    console.error('GET /api/pharmacy/dashboard error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
