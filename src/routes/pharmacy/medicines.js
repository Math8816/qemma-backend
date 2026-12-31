// src/routes/pharmacy/medicines.js
// Pharmacy medicine read model + pharmacy-specific details.
// Medicine base data (name/category/company/prices/units) stays in products.

const express = require('express');
const { queryAsUser } = require('../../db-rls');
const { requirePermission } = require('../../middleware/permissions');

const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const clampInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

const textOrNull = (value) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const v = String(value).trim();
  return v || null;
};

const toBool = (value) => value === true || value === 'true' || value === 1 || value === '1';

const MEDICINE_SELECT = `
  p.id,
  p.name,
  p.category_id,
  p.company_id,
  p.created_at,
  p.updated_at,
  c.name AS category_name,
  c.color AS category_color,
  co.name AS company_name,
  d.id AS details_id,
  d.english_name,
  d.catalog_class,
  d.dosage_form,
  d.strength,
  d.route,
  COALESCE(d.is_active, true) AS is_active,
  COALESCE(
    (SELECT SUM(pb.quantity_base)
       FROM product_batches pb
      WHERE pb.product_id = p.id AND pb.tenant_id = $1),
    0
  )::float8 AS stock_base,
  COALESCE(
    (SELECT COUNT(*)
       FROM product_batches pb
      WHERE pb.product_id = p.id AND pb.tenant_id = $1 AND pb.quantity_base > 0),
    0
  )::int AS active_batch_count,
  (SELECT MIN(pb.expiry_date)
     FROM product_batches pb
    WHERE pb.product_id = p.id AND pb.tenant_id = $1 AND pb.quantity_base > 0) AS nearest_expiry,
  COALESCE(
    (SELECT SUM(pb.quantity_base)
       FROM product_batches pb
      WHERE pb.product_id = p.id AND pb.tenant_id = $1
        AND pb.quantity_base > 0 AND pb.expiry_date >= CURRENT_DATE),
    0
  )::float8 AS valid_stock_base,
  COALESCE(
    (SELECT COUNT(*)
       FROM product_batches pb
      WHERE pb.product_id = p.id AND pb.tenant_id = $1
        AND pb.quantity_base > 0 AND pb.expiry_date >= CURRENT_DATE),
    0
  )::int AS valid_batch_count,
  (SELECT MIN(pb.expiry_date)
     FROM product_batches pb
    WHERE pb.product_id = p.id AND pb.tenant_id = $1
      AND pb.quantity_base > 0 AND pb.expiry_date >= CURRENT_DATE) AS nearest_valid_expiry,
  COALESCE(
    (SELECT json_agg(
       json_build_object(
         'id', ai.id,
         'name', ai.name,
         'strength', ai.strength,
         'sort_order', ai.sort_order
       ) ORDER BY ai.sort_order, ai.name
     )
       FROM active_ingredients ai
      WHERE ai.product_id = p.id AND ai.tenant_id = $1),
    '[]'::json
  ) AS ingredients,
  COALESCE(
    (SELECT json_agg(
       json_build_object(
         'id', pu.id,
         'unit_id', pu.unit_id,
         'unit_name', u.name,
         'unit_symbol', u.symbol,
         'quantity', pu.quantity::float8,
         'min_quantity', pu.min_quantity::float8,
         'barcode', pu.barcode,
         'cost', pu.cost::float8,
         'retail_price', pu.retail_price::float8,
         'wholesale_price', pu.wholesale_price::float8,
         'conversion_factor', pu.conversion_factor::float8,
         'is_base', pu.is_base
       ) ORDER BY pu.is_base DESC, pu.created_at
     )
       FROM product_units pu
       LEFT JOIN units u ON u.id = pu.unit_id
      WHERE pu.product_id = p.id AND pu.tenant_id = $1),
    '[]'::json
  ) AS units
`;

// GET /api/pharmacy/medicines
router.get('/', async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { q, category_id, company_id, include_inactive } = req.query;

    if (category_id && !UUID_RE.test(String(category_id))) {
      return res.status(400).json({ ok: false, error: 'invalid_category_id' });
    }
    if (company_id && !UUID_RE.test(String(company_id))) {
      return res.status(400).json({ ok: false, error: 'invalid_company_id' });
    }

    const params = [tenantId];
    const where = ['p.tenant_id = $1'];

    if (q && String(q).trim()) {
      params.push(`%${String(q).trim()}%`);
      where.push(`p.name ILIKE $${params.length}`);
    }
    if (category_id) {
      params.push(category_id);
      where.push(`p.category_id = $${params.length}`);
    }
    if (company_id) {
      params.push(company_id);
      where.push(`p.company_id = $${params.length}`);
    }
    if (include_inactive !== 'true' && include_inactive !== '1') {
      where.push('COALESCE(d.is_active, true) = true');
    }

    const limit = clampInt(req.query.limit, 100, 1, 200);
    const offset = clampInt(req.query.offset, 0, 0, 100000);

    params.push(limit);
    const limitIndex = params.length;
    params.push(offset);
    const offsetIndex = params.length;

    const result = await queryAsUser(
      user,
      `SELECT ${MEDICINE_SELECT}
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN companies co ON co.id = p.company_id
         LEFT JOIN pharmacy_product_details d
           ON d.product_id = p.id AND d.tenant_id = p.tenant_id
        WHERE ${where.join(' AND ')}
        ORDER BY p.name
        LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );

    return res.json({
      ok: true,
      count: result.rows.length,
      limit,
      offset,
      data: result.rows,
    });
  } catch (err) {
    console.error('GET /api/pharmacy/medicines error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// GET /api/pharmacy/medicines/:productId
router.get('/:productId', async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const productId = req.params.productId;

    if (!UUID_RE.test(productId)) {
      return res.status(400).json({ ok: false, error: 'invalid_medicine_id' });
    }

    const result = await queryAsUser(
      user,
      `SELECT ${MEDICINE_SELECT},
              COALESCE(
                (SELECT json_agg(
                   json_build_object(
                     'id', pb.id,
                     'batch_number', pb.batch_number,
                     'expiry_date', pb.expiry_date,
                     'quantity_base', pb.quantity_base::float8,
                     'days_to_expiry', (pb.expiry_date - CURRENT_DATE)::int,
                     'created_at', pb.created_at
                   ) ORDER BY pb.expiry_date, pb.created_at
                 )
                   FROM product_batches pb
                  WHERE pb.product_id = p.id AND pb.tenant_id = $1),
                '[]'::json
              ) AS batches
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN companies co ON co.id = p.company_id
         LEFT JOIN pharmacy_product_details d
           ON d.product_id = p.id AND d.tenant_id = p.tenant_id
        WHERE p.id = $2 AND p.tenant_id = $1`,
      [tenantId, productId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: 'medicine_not_found' });
    }

    return res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /api/pharmacy/medicines/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// PUT /api/pharmacy/medicines/:productId/details
router.put('/:productId/details', requirePermission('products'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const productId = req.params.productId;

    if (!UUID_RE.test(productId)) {
      return res.status(400).json({ ok: false, error: 'invalid_medicine_id' });
    }

    const productResult = await queryAsUser(
      user,
      'SELECT id FROM products WHERE id = $1 AND tenant_id = $2 LIMIT 1',
      [productId, tenantId]
    );
    if (!productResult.rows.length) {
      return res.status(404).json({ ok: false, error: 'medicine_not_found' });
    }

    const existingResult = await queryAsUser(
      user,
      'SELECT * FROM pharmacy_product_details WHERE product_id = $1 AND tenant_id = $2 LIMIT 1',
      [productId, tenantId]
    );
    const existing = existingResult.rows[0] || null;

    const dosageForm =
      req.body.dosage_form !== undefined
        ? textOrNull(req.body.dosage_form)
        : existing?.dosage_form ?? null;
    const strength =
      req.body.strength !== undefined
        ? textOrNull(req.body.strength)
        : existing?.strength ?? null;
    const route =
      req.body.route !== undefined
        ? textOrNull(req.body.route)
        : existing?.route ?? null;
    const isActive =
      req.body.is_active !== undefined
        ? toBool(req.body.is_active)
        : existing?.is_active !== false;

    const result = await queryAsUser(
      user,
      `INSERT INTO pharmacy_product_details
         (tenant_id, organization_id, product_id, dosage_form, strength, route, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (product_id)
       DO UPDATE SET
         dosage_form = EXCLUDED.dosage_form,
         strength = EXCLUDED.strength,
         route = EXCLUDED.route,
         is_active = EXCLUDED.is_active,
         updated_at = NOW()
       RETURNING *`,
      [
        tenantId,
        user.organization_id || null,
        productId,
        dosageForm,
        strength,
        route,
        isActive,
      ]
    );

    if (typeof req.audit === 'function') {
      await req.audit({
        action: existing ? 'update' : 'create',
        tableName: 'pharmacy_product_details',
        recordId: result.rows[0].id,
        oldData: existing,
        newData: result.rows[0],
      });
    }

    return res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /api/pharmacy/medicines/:id/details error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
