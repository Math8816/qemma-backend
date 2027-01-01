// ═══════════════════════════════════════════════
//  src/routes/stock.js
//  المخزون — stock + inventory_log + product_units
// inventory_log = المصدر الوحيد
// كل التعديلات تمر بـ recordMovement
// ═══════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { recordMovement } = require('../services/inventorySync');
const {
  applyInventoryCostMovement,
  getAverageCost,
} = require('../services/inventoryCosting');
const { lockInventoryTenant } = require('../services/inventoryLock');
const { assertPeriodOpen } = require('../services/accountingPeriodLock');
const { factorOf } = require('../helpers/unitConversion');
const { requirePermission } = require('../middleware/permissions');
const { sendDbError } = require('../utils/dbErrorResponse');

const router = express.Router();
router.use(auditMiddleware);

// ─── Helper: صف stock (قراءة فقط) ───
async function getStockRow(user, tenantId, productId, unitId) {
  const result = await queryAsUser(
    user,
    `SELECT id, quantity, min_quantity FROM stock
 WHERE tenant_id = $1 AND product_id = $2 AND unit_id = $3 LIMIT 1`,
    [tenantId, productId, unitId]
  );
  return result.rows[0] || null;
}

// ═══════════════════════════════════════════════
//  GET /api/stock/rls/list — كل المخزون
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT
 s.id,
 s.product_id,
 s.unit_id,
 s.quantity,
 s.min_quantity,
 s.tenant_id,
 s.organization_id,
 s.updated_at,
 p.name AS product_name,
 p.name AS name,
 u.name AS unit_name,
 p.category_id AS category_id,
 u.symbol AS unit_symbol,
 COALESCE(pu.cost, 0) AS cost,
 COALESCE(pu.retail_price, 0) AS retail_price,
 COALESCE(pu.retail_price, 0) AS price,
 COALESCE(pu.wholesale_price, 0) AS wholesale_price,
 pu.barcode AS barcode,
 COALESCE(pu.conversion_factor, 1) AS conversion_factor,
 floor(COALESCE(s.quantity, 0)) AS available
 FROM stock s
 LEFT JOIN products p ON p.id = s.product_id
 LEFT JOIN units u ON u.id = s.unit_id
 LEFT JOIN product_units pu
 ON pu.product_id = s.product_id AND pu.unit_id = s.unit_id
 ORDER BY p.name
 LIMIT 500`
    );
    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /stock/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/stock/rls/detailed
// ═══════════════════════════════════════════════
router.get('/rls/detailed', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT
 s.id AS stock_id,
 s.product_id,
 s.unit_id,
 s.quantity,
 s.min_quantity,
 s.updated_at,
 p.name AS product_name,
 u.name AS unit_name,
 u.symbol AS unit_symbol,
 COALESCE(pu.conversion_factor, 1) AS conversion_factor
 FROM stock s
 LEFT JOIN products p ON p.id = s.product_id
 LEFT JOIN units u ON u.id = s.unit_id
 LEFT JOIN product_units pu
 ON pu.product_id = s.product_id
 AND pu.unit_id = s.unit_id
 AND pu.tenant_id = s.tenant_id
 ORDER BY p.name, u.name`
    );

    const grouped = {};
    (result.rows || []).forEach((s) => {
      const key = s.product_id;
      if (!grouped[key]) {
        grouped[key] = {
          product_id: s.product_id,
          product_name: s.product_name || '—',
          units: [],
          total_quantity: 0,
        };
      }
      grouped[key].units.push({
        stock_id: s.stock_id,
        unit_id: s.unit_id,
        unit_name: s.unit_name || '—',
        unit_symbol: s.unit_symbol || '',
        quantity: Number(s.quantity) || 0,
        min_quantity: Number(s.min_quantity) || 0,
        conversion_factor: Number(s.conversion_factor) || 1,
        updated_at: s.updated_at,
      });
      grouped[key].total_quantity +=
        (Number(s.quantity) || 0) * (Number(s.conversion_factor) || 1);
    });

    res.json({
      ok: true,
      count: Object.keys(grouped).length,
      data: Object.values(grouped),
    });
  } catch (err) {
    console.error('GET /stock/rls/detailed error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/stock/rls/product/:productId
// ═══════════════════════════════════════════════
router.get('/rls/product/:productId', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT
 COALESCE(s.id, pu.id) AS id,
 pu.product_id,
 pu.unit_id,
 COALESCE(s.quantity, pu.quantity, 0) AS quantity,
 COALESCE(s.min_quantity, pu.min_quantity, 0) AS min_quantity,
 pu.barcode, pu.cost, pu.wholesale_price, pu.retail_price,
 pu.conversion_factor, pu.is_base,
 u.name AS unit_name, u.symbol AS unit_symbol,
 p.name AS product_name
 FROM product_units pu
 LEFT JOIN stock s
 ON s.product_id = pu.product_id AND s.unit_id = pu.unit_id
 LEFT JOIN units u ON u.id = pu.unit_id
 LEFT JOIN products p ON p.id = pu.product_id
 WHERE pu.product_id = $1
 ORDER BY pu.is_base DESC, (COALESCE(pu.conversion_factor, 1) = 1) DESC, pu.created_at`,
      [req.params.productId]
    );
    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /stock/rls/product error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/stock/rls/low-stock
// ═══════════════════════════════════════════════
router.get('/rls/low-stock', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT
 s.id, s.product_id, s.unit_id,
 s.quantity, s.min_quantity,
 p.name AS product_name,
 p.name AS name,
 u.name AS unit_name, u.symbol AS unit_symbol,
 COALESCE(pu.cost, 0) AS cost,
 COALESCE(pu.retail_price, 0) AS retail_price,
 COALESCE(pu.retail_price, 0) AS price
 FROM stock s
 LEFT JOIN products p ON p.id = s.product_id
 LEFT JOIN units u ON u.id = s.unit_id
 LEFT JOIN product_units pu
 ON pu.product_id = s.product_id AND pu.unit_id = s.unit_id
 WHERE s.quantity <= s.min_quantity
 ORDER BY (s.min_quantity - s.quantity) DESC`
    );
    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /stock/rls/low-stock error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/stock/rls/log
// ═══════════════════════════════════════════════
router.get('/rls/log', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const {
      product_id,
      entry_type,
      type,
      start_date,
      end_date,
      limit = 200,
    } = req.query;

    const finalEntryType = entry_type || type;

    let where = 'WHERE 1=1';
    const params = [];

    if (product_id) {
      params.push(product_id);
      where += ` AND product_id = $${params.length}`;
    }
    if (finalEntryType) {
      params.push(finalEntryType);
      where += ` AND entry_type = $${params.length}`;
    }
    if (start_date) {
      params.push(start_date);
      where += ` AND date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      where += ` AND date <= $${params.length}`;
    }

    params.push(Math.min(parseInt(limit) || 200, 1000));

    const result = await queryAsUser(
      user,
      `SELECT
 il.*,
 il.entry_type AS type,
 p.name AS product_join_name
 FROM inventory_log il
 LEFT JOIN products p ON p.id = il.product_id
${where}
 ORDER BY il.created_at DESC
 LIMIT $${params.length}`,
      params
    );

    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /stock/rls/log error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/stock/rls/verify-balance
// يقارن stock.quantity مع SUM(inventory_log.change_amount)
// ═══════════════════════════════════════════════
router.post('/rls/verify-balance', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const [stocksRes, logsRes] = await Promise.all([
      queryAsUser(
        user,
        `SELECT s.product_id, s.unit_id, s.quantity
 FROM stock s
 JOIN product_units pu
 ON pu.product_id = s.product_id
 AND pu.unit_id = s.unit_id
 AND pu.tenant_id = s.tenant_id
 WHERE s.tenant_id = $1 AND pu.is_base = true`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `SELECT product_id,
 SUM(COALESCE(base_quantity, change_amount)) AS base_amount
 FROM inventory_log
 WHERE tenant_id = $1
 GROUP BY product_id`,
        [tenantId]
      ),
    ]);

    const logsMap = {};
    (logsRes.rows || []).forEach((l) => {
      logsMap[l.product_id] = Number(l.base_amount) || 0;
    });

    const discrepancies = [];
    for (const s of stocksRes.rows || []) {
      const cached = Number(s.quantity) || 0;
      const calculated = logsMap[s.product_id] || 0;
      const diff = cached - calculated;

      if (Math.abs(diff) > 0.001) {
        discrepancies.push({
          product_id: s.product_id,
          unit_id: s.unit_id,
          cached,
          calculated,
          difference: diff,
        });
      }
    }

    res.json({
      ok: true,
      total_checked: (stocksRes.rows || []).length,
      discrepancies_count: discrepancies.length,
      discrepancies,
    });
  } catch (err) {
    console.error('POST /stock/rls/verify-balance error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/stock/rls/adjust
// تعديل يدوي — يستخدم recordMovement
// يقبل type أو entry_type
// ═══════════════════════════════════════════════
router.post('/rls/adjust', optionalAuth, requirePermission('inventory'), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const {
      product_id,
      product_name,
      unit_id,
      change_amount,
      entry_type,
      type,
      reason,
      unit_cost = 0,
    } = req.body;

    const finalEntryType = entry_type || type || 'adjustment';
    const numericChange = Number(change_amount);

    if (!product_id || !unit_id || change_amount === undefined) {
      return res.status(400).json({
        ok: false,
        error: 'product_id, unit_id, change_amount are required',
      });
    }
    if (!Number.isFinite(numericChange) || numericChange === 0) {
      return res.status(400).json({ ok: false, error: 'invalid_change_amount' });
    }
    if (!['adjustment', 'opening'].includes(finalEntryType)) {
      return res.status(400).json({ ok: false, error: 'invalid_entry_type' });
    }

    const movementDate = new Date().toISOString().split('T')[0];
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);
    await assertPeriodOpen(client, tenantId, movementDate);

    // قبل الاستدعاء
   let finalProductName = product_name;
   if (!finalProductName && product_id) {
     const pr = await client.query(`SELECT name FROM products WHERE id = $1`, [product_id]);
     finalProductName = pr.rows[0]?.name || null;
   }

    const factor = await factorOf(client, product_id, unit_id);
    const currentAverage = await getAverageCost(client, tenantId, product_id);
    const suppliedCost = Number(unit_cost) || 0;
    const baseUnitCost =
      suppliedCost > 0
        ? suppliedCost / Math.max(factor, 0.0001)
        : currentAverage;

    await applyInventoryCostMovement({
      client,
      tenantId,
      productId: product_id,
      baseQuantityDelta: numericChange * factor,
      baseUnitCost,
    });

    const result = await recordMovement(client, {
      tenantId,
      organizationId: user.organization_id || null,
      productId: product_id,
      productName: finalProductName,
      unitId: unit_id,
      changeAmount: numericChange,
      entryType: finalEntryType,
      reason: reason || 'تعديل يدوي',
      unitCost: suppliedCost,
      baseUnitCost,
      createdBy: user.sub,
      createdByName: user.email,
      date: movementDate,
      allowNegative: false,
    });

    await client.query('COMMIT');

    await req.audit({
      action: 'adjust',
      tableName: 'stock',
      recordId: product_id,
      newData: result,
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /stock/rls/adjust error:', err.message);

    if (sendDbError(res, err)) return;

    // Business errors
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code || 'business_error',
        message: err.message,
        ...(err.details && { details: err.details }),
      });
    }

    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/stock/rls/apply-invoice
// يستخدم recordMovement
// ═══════════════════════════════════════════════
router.post('/rls/apply-invoice', optionalAuth, requirePermission('inventory'), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const { invoiceId, invoiceNumber, invoiceType, items = [], date } = req.body;

    if (!['sale', 'purchase'].includes(invoiceType)) {
      return res.status(400).json({ ok: false, error: 'invalid invoiceType' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, error: 'items_required' });
    }

    const finalDate = date || new Date().toISOString().split('T')[0];
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);
    await assertPeriodOpen(client, tenantId, finalDate);

    if (invoiceId) {
      const alreadyApplied = await client.query(
        `SELECT 1 FROM inventory_log
          WHERE tenant_id = $1 AND reference_id = $2 AND entry_type = $3
          LIMIT 1`,
        [tenantId, invoiceId, invoiceType]
      );
      if (alreadyApplied.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ ok: false, error: 'already_applied' });
      }
    }

    const results = [];
    const errors = [];
    const direction = invoiceType === 'sale' ? -1 : 1;

    for (const item of items) {
      try {
        const factor = await factorOf(client, item.product_id, item.unit_id);
        const suppliedCost = Number(item.cost || item.price || 0);
        const currentAverage =
          invoiceType === 'sale'
            ? await getAverageCost(client, tenantId, item.product_id)
            : 0;
        const unitCost =
          invoiceType === 'sale'
            ? currentAverage * factor
            : suppliedCost;
        const baseUnitCost =
          invoiceType === 'sale'
            ? currentAverage
            : suppliedCost / Math.max(factor, 0.0001);

        if (invoiceType === 'purchase' && suppliedCost > 0) {
          await applyInventoryCostMovement({
            client,
            tenantId,
            productId: item.product_id,
            baseQuantityDelta: Math.abs(Number(item.quantity) || 0) * factor,
            baseUnitCost,
          });
        }

        const r = await recordMovement(client, {
          tenantId,
          organizationId: user.organization_id || null,
          productId: item.product_id,
          productName: item.product_name,
          unitId: item.unit_id,
          changeAmount: direction * (Number(item.quantity) || 0),
          entryType: invoiceType === 'sale' ? 'sale' : 'purchase',
          reason: invoiceType === 'sale' ? 'فاتورة مبيعات' : 'فاتورة مشتريات',
          referenceId: invoiceId,
          referenceNumber: invoiceNumber,
          unitCost,
          baseUnitCost,
          createdBy: user.sub,
          createdByName: user.email,
          date: finalDate,
        });
        results.push({ product_id: item.product_id, ...r });
      } catch (e) {
        errors.push({ product_id: item.product_id, error: e.message });
      }
    }

    if (errors.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'invoice_stock_failed',
        message: 'فشلت العملية بالكامل — لم يتم تعديل المخزون',
        errors,
      });
    }

    await client.query('COMMIT');

    await req.audit({
      action: invoiceType === 'sale' ? 'sale-invoice' : 'purchase-invoice',
      tableName: 'stock',
      recordId: invoiceId,
      newData: { results, errors },
    });

    res.json({ ok: true, applied: results.length, errors, results });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /stock/rls/apply-invoice error:', err.message);
    if (sendDbError(res, err)) return;
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code || 'business_error',
        message: err.message,
        ...(err.details && { details: err.details }),
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/stock/rls/apply-return
// يستخدم recordMovement
// ═══════════════════════════════════════════════
router.post('/rls/apply-return', optionalAuth, requirePermission('inventory'), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const { returnId, returnNumber, returnType, items = [], date } = req.body;

    if (!['sales_return', 'purchase_return'].includes(returnType)) {
      return res.status(400).json({ ok: false, error: 'invalid returnType' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, error: 'items_required' });
    }

    const finalDate = date || new Date().toISOString().split('T')[0];
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);
    await assertPeriodOpen(client, tenantId, finalDate);

    if (returnId) {
      const alreadyApplied = await client.query(
        `SELECT 1 FROM inventory_log
          WHERE tenant_id = $1 AND reference_id = $2 AND entry_type = $3
          LIMIT 1`,
        [tenantId, returnId, returnType]
      );
      if (alreadyApplied.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ ok: false, error: 'already_applied' });
      }
    }

    const results = [];
    const errors = [];
    const direction = returnType === 'sales_return' ? 1 : -1;

    for (const item of items) {
      try {
        const factor = await factorOf(client, item.product_id, item.unit_id);
        const currentAverage = await getAverageCost(client, tenantId, item.product_id);
        const suppliedCost = Number(item.price || item.cost || 0);
        const baseUnitCost =
          returnType === 'sales_return'
            ? currentAverage
            : suppliedCost / Math.max(factor, 0.0001);
        const unitCost = baseUnitCost * factor;

        await applyInventoryCostMovement({
          client,
          tenantId,
          productId: item.product_id,
          baseQuantityDelta: direction * (Number(item.quantity) || 0) * factor,
          baseUnitCost,
        });

        const r = await recordMovement(client, {
          tenantId,
          organizationId: user.organization_id || null,
          productId: item.product_id,
          productName: item.product_name,
          unitId: item.unit_id,
          changeAmount: direction * (Number(item.quantity) || 0),
          entryType: returnType,
          reason: returnType === 'sales_return' ? 'مرتجع مبيعات' : 'مرتجع مشتريات',
          referenceId: returnId,
          referenceNumber: returnNumber,
          unitCost,
          baseUnitCost,
          createdBy: user.sub,
          createdByName: user.email,
          date: finalDate,
          allowNegative: false,
        });
        results.push({ product_id: item.product_id, ...r });
      } catch (e) {
        errors.push({ product_id: item.product_id, error: e.message });
      }
    }

    if (errors.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'insufficient_stock',
        message: 'فشلت العملية — لا يمكن أن يصبح المخزون سالبًا',
        applied: 0,
        errors,
      });
    }

    await client.query('COMMIT');

    await req.audit({
      action: returnType,
      tableName: 'stock',
      recordId: returnId,
      newData: { results, errors },
    });

    res.json({ ok: true, applied: results.length, errors, results });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /stock/rls/apply-return error:', err.message);
    if (sendDbError(res, err)) return;
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code || 'business_error',
        message: err.message,
        ...(err.details && { details: err.details }),
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/stock/rls/check-availability
// ═══════════════════════════════════════════════
router.post('/rls/check-availability', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const { items = [] } = req.body;
    const unavailable = [];

    for (const item of items) {
      const stock = await getStockRow(user, user.tenant_id, item.product_id, item.unit_id);
      const available = Number(stock?.quantity || 0);
      if (available < Number(item.quantity || 0)) {
        unavailable.push({
          product_id: item.product_id,
          product_name: item.product_name,
          requested: Number(item.quantity || 0),
          available,
        });
      }
    }

    res.json({ ok: unavailable.length === 0, available: unavailable.length === 0, unavailable });
  } catch (err) {
    console.error('POST /stock/rls/check-availability error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;