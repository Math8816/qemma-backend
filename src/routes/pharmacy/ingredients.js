// src/routes/pharmacy/ingredients.js
// Active ingredients per medicine (shared products table + active_ingredients).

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

// GET /api/pharmacy/ingredients?q=&product_id=
router.get('/', async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { q, product_id } = req.query;

    if (product_id && !UUID_RE.test(String(product_id))) {
      return res.status(400).json({ ok: false, error: 'invalid_product_id' });
    }

    const params = [tenantId];
    const where = ['ai.tenant_id = $1'];

    if (q && String(q).trim()) {
      params.push(`%${String(q).trim()}%`);
      where.push(`ai.name ILIKE $${params.length}`);
    }
    if (product_id) {
      params.push(product_id);
      where.push(`ai.product_id = $${params.length}`);
    }

    const limit = clampInt(req.query.limit, 200, 1, 500);
    params.push(limit);
    const limitIndex = params.length;

    const result = await queryAsUser(
      user,
      `SELECT
         ai.id,
         ai.product_id,
         ai.name,
         ai.strength,
         ai.sort_order,
         ai.created_at,
         p.name AS product_name
       FROM active_ingredients ai
       JOIN products p
         ON p.id = ai.product_id AND p.tenant_id = ai.tenant_id
      WHERE ${where.join(' AND ')}
      ORDER BY p.name, ai.sort_order, ai.name
      LIMIT $${limitIndex}`,
      params
    );

    return res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /api/pharmacy/ingredients error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/pharmacy/ingredients
router.post('/', requirePermission('products'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { product_id, name, strength, sort_order } = req.body || {};

    if (!UUID_RE.test(String(product_id || ''))) {
      return res.status(400).json({ ok: false, error: 'invalid_product_id' });
    }
    if (!name || !String(name).trim()) {
      return res.status(400).json({ ok: false, error: 'name_required' });
    }

    const productResult = await queryAsUser(
      user,
      'SELECT id FROM products WHERE id = $1 AND tenant_id = $2 LIMIT 1',
      [product_id, tenantId]
    );
    if (!productResult.rows.length) {
      return res.status(404).json({ ok: false, error: 'medicine_not_found' });
    }

    const result = await queryAsUser(
      user,
      `INSERT INTO active_ingredients
         (tenant_id, organization_id, product_id, name, strength, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        tenantId,
        user.organization_id || null,
        product_id,
        String(name).trim(),
        textOrNull(strength) ?? null,
        clampInt(sort_order, 0, 0, 100000),
      ]
    );

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'create',
        tableName: 'active_ingredients',
        recordId: result.rows[0].id,
        newData: result.rows[0],
      });
    }

    return res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'ingredient_already_exists' });
    }
    console.error('POST /api/pharmacy/ingredients error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// PUT /api/pharmacy/ingredients/:id
router.put('/:id', requirePermission('products'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { id } = req.params;
    const body = req.body || {};

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: 'invalid_ingredient_id' });
    }

    const existingResult = await queryAsUser(
      user,
      'SELECT * FROM active_ingredients WHERE id = $1 AND tenant_id = $2 LIMIT 1',
      [id, tenantId]
    );
    if (!existingResult.rows.length) {
      return res.status(404).json({ ok: false, error: 'ingredient_not_found' });
    }

    const updates = [];
    const params = [];

    if (body.name !== undefined) {
      if (!String(body.name).trim()) {
        return res.status(400).json({ ok: false, error: 'name_required' });
      }
      params.push(String(body.name).trim());
      updates.push(`name = $${params.length}`);
    }
    if (body.strength !== undefined) {
      params.push(textOrNull(body.strength));
      updates.push(`strength = $${params.length}`);
    }
    if (body.sort_order !== undefined) {
      params.push(clampInt(body.sort_order, 0, 0, 100000));
      updates.push(`sort_order = $${params.length}`);
    }

    if (!updates.length) {
      return res.status(400).json({ ok: false, error: 'no_fields_to_update' });
    }

    params.push(id);
    const idIndex = params.length;
    params.push(tenantId);
    const tenantIndex = params.length;

    const result = await queryAsUser(
      user,
      `UPDATE active_ingredients
          SET ${updates.join(', ')}
        WHERE id = $${idIndex} AND tenant_id = $${tenantIndex}
        RETURNING *`,
      params
    );

    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: 'ingredient_not_found' });
    }

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'update',
        tableName: 'active_ingredients',
        recordId: result.rows[0].id,
        oldData: existingResult.rows[0],
        newData: result.rows[0],
      });
    }

    return res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'ingredient_already_exists' });
    }
    console.error('PUT /api/pharmacy/ingredients/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// DELETE /api/pharmacy/ingredients/:id
router.delete('/:id', requirePermission('products'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { id } = req.params;

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: 'invalid_ingredient_id' });
    }

    const result = await queryAsUser(
      user,
      'DELETE FROM active_ingredients WHERE id = $1 AND tenant_id = $2 RETURNING *',
      [id, tenantId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: 'ingredient_not_found' });
    }

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'delete',
        tableName: 'active_ingredients',
        recordId: result.rows[0].id,
        oldData: result.rows[0],
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/pharmacy/ingredients/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
