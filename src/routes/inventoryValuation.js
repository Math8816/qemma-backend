// ═══════════════════════════════════════════════════════════════
//  src/routes/inventoryValuation.js  —  (جديد)
//  GET /api/inventory/valuation
//
//  ✅ تقييم المخزون على الخادم (المصدر الوحيد)
//  ✅ يعتمد على صف الوحدة الأساسية لكل منتج (conversion_factor = 1)
//     لتجنّب العدّ المزدوج بين وحدات نفس المنتج
//  ✅ RLS عبر queryAsUser + tenant guard
//
//  التركيب في app.js:
//    app.use('/api/inventory', require('./routes/inventoryValuation'));
//  (لا يتعارض مع مسارات /api/inventory القائمة لأن المسار فريد)
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { money } = require('../utils/money');

const router = express.Router();

const BASE_UNITS_CTE = `
  WITH base_units AS (
    SELECT DISTINCT ON (pu.product_id)
           pu.product_id,
           pu.unit_id,
           COALESCE(pu.quantity, 0)::numeric      AS quantity,
           COALESCE(pu.cost, 0)::numeric          AS cost,
           COALESCE(pu.retail_price, 0)::numeric  AS retail_price
    FROM product_units pu
    WHERE pu.tenant_id = $1
    ORDER BY pu.product_id,
             COALESCE(pu.conversion_factor, 1) ASC,
             pu.unit_id
  )
`;

// ═══════════════════════════════════════════════════════════════
//  GET /api/inventory/valuation[?include=products&limit=500]
// ═══════════════════════════════════════════════════════════════
router.get('/valuation', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    // 1) الملخّص
    const summary = await queryAsUser(
      user,
      `${BASE_UNITS_CTE}
       SELECT COUNT(*)::int                                        AS products_count,
              COALESCE(SUM(quantity * cost), 0)                    AS total_cost_value,
              COALESCE(SUM(quantity * retail_price), 0)            AS total_price_value,
              COALESCE(SUM(quantity), 0)                           AS total_quantity
       FROM base_units`,
      [tenantId]
    );

    const row = summary.rows[0] || {};
    const totalCostValue = money(row.total_cost_value);
    const totalPriceValue = money(row.total_price_value);
    const profitMargin =
      totalCostValue > 0
        ? Math.round(((totalPriceValue - totalCostValue) / totalCostValue) * 10000) / 100
        : 0;

    const data = {
      currency: 'OMR',
      products_count: Number(row.products_count) || 0,
      total_quantity: money(row.total_quantity),
      total_cost_value: totalCostValue,
      total_price_value: totalPriceValue,
      profit_margin: profitMargin,
    };

    // 2) تفاصيل اختيارية
    if (String(req.query.include || '') === 'products') {
      const limit = Math.min(parseInt(req.query.limit, 10) || 500, 2000);

      const products = await queryAsUser(
        user,
        `${BASE_UNITS_CTE}
         SELECT bu.product_id,
                COALESCE(p.name, bu.product_id::text) AS product_name,
                bu.quantity,
                bu.cost,
                bu.retail_price,
                ROUND((bu.quantity * bu.cost)::numeric, 3)         AS cost_value,
                ROUND((bu.quantity * bu.retail_price)::numeric, 3) AS price_value
         FROM base_units bu
         LEFT JOIN products p ON p.id = bu.product_id
         ORDER BY (bu.quantity * bu.cost) DESC
         LIMIT $2`,
        [tenantId, limit]
      );

      data.products = products.rows.map((p) => ({
        product_id: p.product_id,
        product_name: p.product_name,
        quantity: Number(p.quantity) || 0,
        cost: money(p.cost),
        retail_price: money(p.retail_price),
        cost_value: money(p.cost_value),
        price_value: money(p.price_value),
      }));
    }

    res.json({
      ok: true,
      generated_at: new Date().toISOString(),
      data,
    });
  } catch (err) {
    console.error('GET /inventory/valuation error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
