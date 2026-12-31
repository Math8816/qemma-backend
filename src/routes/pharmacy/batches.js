// src/routes/pharmacy/batches.js
// Medicine batches. Quantities are maintained in base units via inventory_log.

const express = require('express');
const { queryAsUser, withRlsTransaction } = require('../../db-rls');
const { recordMovement } = require('../../services/inventorySync');
const { baseUnitIdOf } = require('../../helpers/unitConversion');
const { requirePermission } = require('../../middleware/permissions');

const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const clampInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

const round3 = (value) => Math.round(Number(value) * 1000) / 1000;

const validDate = (value) => {
  if (!DATE_RE.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const normalizeBatch = (row) => {
  if (!row) return row;
  return {
    ...row,
    quantity_base: Number(row.quantity_base),
    ...(row.days_to_expiry !== undefined
      ? { days_to_expiry: Number(row.days_to_expiry) }
      : {}),
  };
};

const httpError = (statusCode, code, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
};

const mapBatchError = (err) => {
  if (err.code === '23505') {
    return { status: 409, body: { ok: false, error: 'batch_already_exists' } };
  }
  if (err.code === 'no_base_unit') {
    return {
      status: 409,
      body: { ok: false, error: 'no_base_unit', message: err.message },
    };
  }
  if (err.statusCode) {
    return { status: err.statusCode, body: { ok: false, error: err.code, message: err.message } };
  }
  return null;
};

const BATCH_FIELDS = `
  pb.id,
  pb.product_id,
  pb.batch_number,
  pb.expiry_date,
  pb.quantity_base::float8 AS quantity_base,
  (pb.expiry_date - CURRENT_DATE)::int AS days_to_expiry,
  pb.created_by,
  pb.created_at,
  pb.updated_at,
  p.name AS product_name,
  c.name AS category_name,
  co.name AS company_name
`;

// GET /api/pharmacy/batches
router.get('/', requirePermission('inventory'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { q, product_id, expiry_from, expiry_to, only_available } = req.query;

    if (product_id && !UUID_RE.test(String(product_id))) {
      return res.status(400).json({ ok: false, error: 'invalid_product_id' });
    }
    if (expiry_from && !validDate(expiry_from)) {
      return res.status(400).json({ ok: false, error: 'invalid_expiry_from' });
    }
    if (expiry_to && !validDate(expiry_to)) {
      return res.status(400).json({ ok: false, error: 'invalid_expiry_to' });
    }

    const params = [tenantId];
    const where = ['pb.tenant_id = $1'];

    if (q && String(q).trim()) {
      params.push(`%${String(q).trim()}%`);
      const idx = params.length;
      where.push(`(pb.batch_number ILIKE $${idx} OR p.name ILIKE $${idx})`);
    }
    if (product_id) {
      params.push(product_id);
      where.push(`pb.product_id = $${params.length}`);
    }
    if (expiry_from) {
      params.push(expiry_from);
      where.push(`pb.expiry_date >= $${params.length}::date`);
    }
    if (expiry_to) {
      params.push(expiry_to);
      where.push(`pb.expiry_date <= $${params.length}::date`);
    }
    if (only_available === 'true' || only_available === '1') {
      where.push('pb.quantity_base > 0');
    }

    const limit = clampInt(req.query.limit, 200, 1, 500);
    const offset = clampInt(req.query.offset, 0, 0, 100000);
    params.push(limit);
    const limitIndex = params.length;
    params.push(offset);
    const offsetIndex = params.length;

    const result = await queryAsUser(
      user,
      `SELECT ${BATCH_FIELDS}
         FROM product_batches pb
         JOIN products p
           ON p.id = pb.product_id AND p.tenant_id = pb.tenant_id
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN companies co ON co.id = p.company_id
        WHERE ${where.join(' AND ')}
        ORDER BY pb.expiry_date ASC, pb.created_at ASC
        LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );

    return res.json({
      ok: true,
      count: result.rows.length,
      limit,
      offset,
      data: result.rows.map(normalizeBatch),
    });
  } catch (err) {
    console.error('GET /api/pharmacy/batches error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// GET /api/pharmacy/batches/:id
router.get('/:id', requirePermission('inventory'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { id } = req.params;

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: 'invalid_batch_id' });
    }

    const result = await queryAsUser(
      user,
      `SELECT ${BATCH_FIELDS}
         FROM product_batches pb
         JOIN products p
           ON p.id = pb.product_id AND p.tenant_id = pb.tenant_id
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN companies co ON co.id = p.company_id
        WHERE pb.id = $2 AND pb.tenant_id = $1`,
      [tenantId, id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: 'batch_not_found' });
    }

    return res.json({ ok: true, data: normalizeBatch(result.rows[0]) });
  } catch (err) {
    console.error('GET /api/pharmacy/batches/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/pharmacy/batches
// An optional initial quantity is written through inventory_log by recordMovement.
router.post('/', requirePermission('inventory'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    const {
      product_id,
      batch_number,
      expiry_date,
      quantity_base = 0,
      reason,
    } = req.body || {};

    if (!UUID_RE.test(String(product_id || ''))) {
      return res.status(400).json({ ok: false, error: 'invalid_product_id' });
    }
    if (!batch_number || !String(batch_number).trim()) {
      return res.status(400).json({ ok: false, error: 'batch_number_required' });
    }
    if (!validDate(expiry_date)) {
      return res.status(400).json({ ok: false, error: 'invalid_expiry_date' });
    }

    const initialQuantity = Number(quantity_base);
    if (!Number.isFinite(initialQuantity) || initialQuantity < 0) {
      return res.status(400).json({ ok: false, error: 'invalid_quantity_base' });
    }
    const quantity = round3(initialQuantity);

    const batch = await withRlsTransaction(user, async (client) => {
      const productResult = await client.query(
        'SELECT id, name FROM products WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [product_id, tenantId]
      );
      if (!productResult.rows.length) {
        throw httpError(404, 'medicine_not_found', 'Medicine not found');
      }

      let inserted;
      try {
        const insertResult = await client.query(
          `INSERT INTO product_batches
             (tenant_id, organization_id, product_id, batch_number, expiry_date, quantity_base, created_by)
           VALUES ($1, $2, $3, $4, $5, 0, $6)
           RETURNING *`,
          [
            tenantId,
            organizationId,
            product_id,
            String(batch_number).trim(),
            expiry_date,
            user.sub,
          ]
        );
        inserted = insertResult.rows[0];
      } catch (err) {
        if (err.code === '23505') {
          throw httpError(409, 'batch_already_exists', 'Batch already exists');
        }
        throw err;
      }

      if (quantity > 0) {
        const baseUnitId = await baseUnitIdOf(client, tenantId, product_id);
        if (!baseUnitId) {
          throw httpError(409, 'no_base_unit', 'No base unit configured for this product');
        }

        await recordMovement(client, {
          tenantId,
          organizationId,
          productId: product_id,
          productName: productResult.rows[0].name,
          unitId: baseUnitId,
          changeAmount: quantity,
          entryType: 'opening',
          reason: reason || 'رصيد افتتاحي للشحنة',
          referenceId: inserted.id,
          referenceNumber: inserted.batch_number,
          createdBy: user.sub,
          createdByName: user.email || null,
          date: new Date().toISOString().split('T')[0],
          allowNegative: false,
          batchId: inserted.id,
          notificationLink: '/pharmacy/batches',
        });

        const updateResult = await client.query(
          `UPDATE product_batches
              SET quantity_base = $1, updated_at = NOW()
            WHERE id = $2 AND tenant_id = $3
            RETURNING *`,
          [quantity, inserted.id, tenantId]
        );
        inserted = updateResult.rows[0];
      }

      return inserted;
    });

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'create',
        tableName: 'product_batches',
        recordId: batch.id,
        newData: batch,
      });
    }

    return res.status(201).json({ ok: true, data: normalizeBatch(batch) });
  } catch (err) {
    const mapped = mapBatchError(err);
    if (mapped) {
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('POST /api/pharmacy/batches error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// PUT /api/pharmacy/batches/:id
router.put('/:id', requirePermission('inventory'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { id } = req.params;
    const { batch_number, expiry_date } = req.body || {};

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: 'invalid_batch_id' });
    }

    const updates = [];
    const params = [];

    if (batch_number !== undefined) {
      if (!String(batch_number).trim()) {
        return res.status(400).json({ ok: false, error: 'batch_number_required' });
      }
      params.push(String(batch_number).trim());
      updates.push(`batch_number = $${params.length}`);
    }
    if (expiry_date !== undefined) {
      if (!validDate(expiry_date)) {
        return res.status(400).json({ ok: false, error: 'invalid_expiry_date' });
      }
      params.push(expiry_date);
      updates.push(`expiry_date = $${params.length}`);
    }

    if (!updates.length) {
      return res.status(400).json({ ok: false, error: 'no_fields_to_update' });
    }

    updates.push('updated_at = NOW()');
    params.push(id);
    const idIndex = params.length;
    params.push(tenantId);
    const tenantIndex = params.length;

    const result = await queryAsUser(
      user,
      `UPDATE product_batches
          SET ${updates.join(', ')}
        WHERE id = $${idIndex} AND tenant_id = $${tenantIndex}
        RETURNING *`,
      params
    );

    if (!result.rows.length) {
      return res.status(404).json({ ok: false, error: 'batch_not_found' });
    }

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'update',
        tableName: 'product_batches',
        recordId: result.rows[0].id,
        newData: result.rows[0],
      });
    }

    return res.json({ ok: true, data: normalizeBatch(result.rows[0]) });
  } catch (err) {
    const mapped = mapBatchError(err);
    if (mapped) {
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('PUT /api/pharmacy/batches/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/pharmacy/batches/:id/adjust
router.post('/:id/adjust', requirePermission('inventory'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    const { id } = req.params;
    const { change_amount, reason } = req.body || {};

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: 'invalid_batch_id' });
    }

    const change = Number(change_amount);
    if (!Number.isFinite(change) || change === 0) {
      return res.status(400).json({ ok: false, error: 'invalid_change_amount' });
    }
    const delta = round3(change);

    const batch = await withRlsTransaction(user, async (client) => {
      const batchResult = await client.query(
        `SELECT pb.*, p.name AS product_name
           FROM product_batches pb
           JOIN products p
             ON p.id = pb.product_id AND p.tenant_id = pb.tenant_id
          WHERE pb.id = $1 AND pb.tenant_id = $2
          FOR UPDATE OF pb`,
        [id, tenantId]
      );
      if (!batchResult.rows.length) {
        throw httpError(404, 'batch_not_found', 'Batch not found');
      }

      const batchRow = batchResult.rows[0];
      const nextQuantity = round3(Number(batchRow.quantity_base) + delta);
      if (nextQuantity < 0) {
        throw httpError(
          409,
          'insufficient_batch_quantity',
          'Insufficient quantity in this batch'
        );
      }

      const baseUnitId = await baseUnitIdOf(client, tenantId, batchRow.product_id);
      if (!baseUnitId) {
        throw httpError(409, 'no_base_unit', 'No base unit configured for this product');
      }

      await recordMovement(client, {
        tenantId,
        organizationId,
        productId: batchRow.product_id,
        productName: batchRow.product_name,
        unitId: baseUnitId,
        changeAmount: delta,
        entryType: 'adjustment',
        reason: reason || 'تعديل كمية الشحنة',
        referenceId: batchRow.id,
        referenceNumber: batchRow.batch_number,
        createdBy: user.sub,
        createdByName: user.email || null,
        date: new Date().toISOString().split('T')[0],
        allowNegative: false,
        batchId: batchRow.id,
        notificationLink: '/pharmacy/batches',
      });

      const updateResult = await client.query(
        `UPDATE product_batches
            SET quantity_base = $1, updated_at = NOW()
          WHERE id = $2 AND tenant_id = $3
          RETURNING *`,
        [nextQuantity, batchRow.id, tenantId]
      );
      return updateResult.rows[0];
    });

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'adjust',
        tableName: 'product_batches',
        recordId: batch.id,
        newData: batch,
      });
    }

    return res.json({ ok: true, data: normalizeBatch(batch) });
  } catch (err) {
    const mapped = mapBatchError(err);
    if (mapped) {
      return res.status(mapped.status).json(mapped.body);
    }
    if (err.code === 'insufficient_stock') {
      return res.status(409).json({
        ok: false,
        error: 'insufficient_stock',
        message: err.message,
      });
    }
    console.error('POST /api/pharmacy/batches/:id/adjust error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// DELETE /api/pharmacy/batches/:id
router.delete('/:id', requirePermission('inventory'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const { id } = req.params;

    if (!UUID_RE.test(id)) {
      return res.status(400).json({ ok: false, error: 'invalid_batch_id' });
    }

    const deleted = await withRlsTransaction(user, async (client) => {
      const batchResult = await client.query(
        'SELECT * FROM product_batches WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [id, tenantId]
      );
      if (!batchResult.rows.length) {
        throw httpError(404, 'batch_not_found', 'Batch not found');
      }

      if (Number(batchResult.rows[0].quantity_base) !== 0) {
        throw httpError(409, 'batch_has_quantity', 'Batch still has quantity');
      }

      const allocations = await client.query(
        'SELECT 1 FROM inventory_batch_allocations WHERE batch_id = $1 AND tenant_id = $2 LIMIT 1',
        [id, tenantId]
      );
      const movements = await client.query(
        'SELECT 1 FROM inventory_log WHERE batch_id = $1 AND tenant_id = $2 LIMIT 1',
        [id, tenantId]
      );
      if (allocations.rows.length || movements.rows.length) {
        throw httpError(409, 'batch_in_use', 'Batch has stock history');
      }

      const result = await client.query(
        'DELETE FROM product_batches WHERE id = $1 AND tenant_id = $2 RETURNING *',
        [id, tenantId]
      );
      return result.rows[0];
    });

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'delete',
        tableName: 'product_batches',
        recordId: deleted.id,
        oldData: deleted,
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    const mapped = mapBatchError(err);
    if (mapped) {
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('DELETE /api/pharmacy/batches/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
