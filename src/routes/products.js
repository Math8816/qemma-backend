// ═══════════════════════════════════════════════
//  src/routes/products.js
//  CRUD كامل مع RLS + Audit + Joins
// ═══════════════════════════════════════════════

const express = require('express');
const { queryAsUser, withRlsTransaction } = require('../db-rls');
const { getSettings } = require('../services/settings/settingsService');
const { generateUniqueBarcode } = require('../helpers/barcode');
const { setAverageCost } = require('../services/inventoryCosting');
const { lockInventoryTenant } = require('../services/inventoryLock');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');

const router = express.Router();

// تفعيل Audit لكل routes هذا الملف
router.use(auditMiddleware);

// ═══════════════════════════════════════════════
//  GET /api/products/rls/list — قائمة كاملة (مع RLS + Joins)
// يجلب: التصنيف + الشركة + الوحدات + الأسعار
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };

    const result = await queryAsUser(
      user,
      `SELECT 
 p.id,
 p.name,
 p.category_id,
 p.company_id,
 p.tenant_id,
 p.organization_id,
 p.created_at,
 p.updated_at,

 -- التصنيف
 c.name AS category_name,
 c.color AS category_color,

 -- الشركة
 co.name AS company_name,

 -- الوحدات (JSON array)
 COALESCE(
 (
 SELECT json_agg(
 json_build_object(
 'id', pu.id,
 'product_id', pu.product_id,
 'unit_id', pu.unit_id,
 'quantity', pu.quantity,
 'min_quantity', pu.min_quantity,
 'barcode', pu.barcode,
 'cost', pu.cost,
 'wholesale_price', pu.wholesale_price,
 'retail_price', pu.retail_price,
 'conversion_factor', pu.conversion_factor,
 'is_base', pu.is_base,
 'unit_name', u.name,
 'unit_symbol', u.symbol
 )
 ORDER BY pu.is_base DESC, (COALESCE(pu.conversion_factor, 1) = 1) DESC, pu.created_at
 )
 FROM product_units pu
 LEFT JOIN units u ON u.id = pu.unit_id
 WHERE pu.product_id = p.id
 ),
 '[]'::json
 ) AS product_units

 FROM products p
 LEFT JOIN categories c ON c.id = p.category_id
 LEFT JOIN companies co ON co.id = p.company_id
 ORDER BY p.name
 LIMIT 200`
    );

    // ─── إضافة حقول مسطحة من أول وحدة (للتوافق مع Frontend القديم) ───
    const enriched = result.rows.map((row) => {
      const firstUnit = row.product_units?.[0] || {};
      return {
        ...row,
        cost: firstUnit.cost || 0,
        price: firstUnit.retail_price || 0,
        retail_price: firstUnit.retail_price || 0,
        wholesale_price: firstUnit.wholesale_price || 0,
        quantity: firstUnit.quantity || 0,
        min_quantity: firstUnit.min_quantity || 5,
        barcode: firstUnit.barcode || null,
        unit_id: firstUnit.unit_id || null,
      };
    });

    res.json({
      ok: true,
      user: user.sub || 'anonymous',
      count: enriched.length,
      data: enriched,
    });
  } catch (err) {
    console.error('GET /products/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/products/rls/:id — منتج واحد مع العلاقات (مع RLS)
// ═══════════════════════════════════════════════
router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };

    const result = await queryAsUser(
      user,
      `SELECT 
 p.*,
 c.name AS category_name,
 c.color AS category_color,
 co.name AS company_name,
 COALESCE(
 (
 SELECT json_agg(
 json_build_object(
 'id', pu.id,
 'product_id', pu.product_id,
 'unit_id', pu.unit_id,
 'quantity', pu.quantity,
 'min_quantity', pu.min_quantity,
 'barcode', pu.barcode,
 'cost', pu.cost,
 'wholesale_price', pu.wholesale_price,
 'retail_price', pu.retail_price,
 'conversion_factor', pu.conversion_factor,
 'is_base', pu.is_base,
 'unit_name', u.name,
 'unit_symbol', u.symbol
 )
 ORDER BY pu.is_base DESC, (COALESCE(pu.conversion_factor, 1) = 1) DESC, pu.created_at
 )
 FROM product_units pu
 LEFT JOIN units u ON u.id = pu.unit_id
 WHERE pu.product_id = p.id
 ),
 '[]'::json
 ) AS product_units
 FROM products p
 LEFT JOIN categories c ON c.id = p.category_id
 LEFT JOIN companies co ON co.id = p.company_id
 WHERE p.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Product not found or access denied' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /products/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/products/rls — إنشاء منتج (مع RLS)
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { name, category_id, company_id, cost } = req.body;
    let { unit_id } = req.body;
    const baseCost = Number(cost) || 0;

    if (!name || name.trim() === '') {
      return res.status(400).json({ ok: false, error: 'name is required' });
    }
    if (!Number.isFinite(baseCost) || baseCost < 0) {
      return res.status(400).json({ ok: false, error: 'invalid_cost' });
    }

    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;

    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required in token' });
    }

    if (!unit_id) {
      const { settings } = await getSettings('tenant', { tenantId });
      unit_id = settings.default_unit_id || null;
    }

    if (!unit_id) {
      return res.status(400).json({
        ok: false,
        error: 'default_unit_required',
        message: 'لم يتم تحديد وحدة أساس افتراضية للمنتجات الجديدة. اضبطها من شاشة قوالب الوحدات.',
      });
    }

    const result = await withRlsTransaction(user, async (client) => {
      const unitResult = await client.query(
        `SELECT id FROM units
 WHERE id = $1 AND tenant_id = $2 AND is_active = true
 LIMIT 1`,
        [unit_id, tenantId]
      );
      if (unitResult.rows.length === 0) {
        const err = new Error('base_unit_not_found');
        err.statusCode = 400;
        throw err;
      }

      const productResult = await client.query(
        `INSERT INTO products
 (name, category_id, company_id, tenant_id, organization_id, weighted_avg_cost)
 VALUES ($1, $2, $3, $4, $5, $6)
 RETURNING *`,
        [name.trim(), category_id || null, company_id || null, tenantId, organizationId, baseCost]
      );

      const product = productResult.rows[0];
      const baseBarcode = await generateUniqueBarcode(client, tenantId);
      await client.query(
        `INSERT INTO product_units
 (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity,
  barcode, cost, conversion_factor, is_base)
 VALUES ($1, $2, $3, $4, 0, 0, $5, $6, 1, true)`,
        [tenantId, organizationId, product.id, unit_id, baseBarcode, baseCost]
      );

      return product;
    });

    await req.audit({
      action: 'create',
      tableName: 'products',
      recordId: result.id,
      newData: result,
    });

    res.status(201).json({ ok: true, data: result });
  } catch (err) {
    if (err.statusCode === 400 && err.message === 'base_unit_not_found') {
      return res.status(400).json({
        ok: false,
        error: 'base_unit_not_found',
        message: 'وحدة الأساس المختارة غير موجودة أو غير نشطة',
      });
    }
    console.error('POST /products/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/products/rls/:id — تحديث منتج (مع RLS)
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { name, category_id, company_id } = req.body;

    if (!name || name.trim() === '') {
      return res.status(400).json({ ok: false, error: 'name is required' });
    }

    const oldResult = await queryAsUser(
      user,
      'SELECT * FROM products WHERE id = $1',
      [req.params.id]
    );

    const result = await queryAsUser(
      user,
      `UPDATE products
 SET name = $1, category_id = $2, company_id = $3, updated_at = NOW()
 WHERE id = $4
 RETURNING *`,
      [name.trim(), category_id || null, company_id || null, req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Product not found or access denied' });
    }

    await req.audit({
      action: 'update',
      tableName: 'products',
      recordId: result.rows[0].id,
      oldData: oldResult.rows[0] || null,
      newData: result.rows[0],
    });

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /products/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/products/rls/:id/base-unit
//  Change the product base unit only before stock/transactions.
//  All conversion factors are rescaled relative to the new base.
// ═══════════════════════════════════════════════
router.put('/rls/:id/base-unit', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const productId = req.params.id;
    const targetUnitId = req.body?.unit_id;
    if (!targetUnitId) {
      return res.status(400).json({ ok: false, error: 'unit_required' });
    }

    const result = await withRlsTransaction(user, async (client) => {
      await lockInventoryTenant(client, user.tenant_id);
      const productResult = await client.query(
        `SELECT id, name FROM products WHERE id = $1 AND tenant_id = $2`,
        [productId, user.tenant_id]
      );
      if (productResult.rows.length === 0) {
        const err = new Error('المنتج غير موجود');
        err.statusCode = 404;
        err.code = 'product_not_found';
        throw err;
      }

      const targetResult = await client.query(
        `SELECT id, unit_id, conversion_factor, is_base
 FROM product_units
 WHERE product_id = $1 AND unit_id = $2 AND tenant_id = $3
 FOR UPDATE`,
        [productId, targetUnitId, user.tenant_id]
      );
      if (targetResult.rows.length === 0) {
        const err = new Error('وحدة الأساس المختارة غير موجودة لهذا المنتج');
        err.statusCode = 400;
        err.code = 'base_unit_not_found';
        throw err;
      }
      if (targetResult.rows[0].is_base) {
        return { changed: false, unit_id: targetUnitId };
      }

      const oldBaseResult = await client.query(
        `SELECT id FROM product_units
 WHERE product_id = $1 AND tenant_id = $2 AND is_base = true
 FOR UPDATE`,
        [productId, user.tenant_id]
      );
      if (oldBaseResult.rows.length === 0) {
        const err = new Error('لا توجد وحدة أساس للمنتج');
        err.statusCode = 409;
        err.code = 'no_base_unit';
        throw err;
      }

      const logResult = await client.query(
        `SELECT 1 FROM inventory_log
 WHERE tenant_id = $1 AND product_id = $2 LIMIT 1`,
        [user.tenant_id, productId]
      );
      const stockResult = await client.query(
        `SELECT 1 FROM stock
 WHERE tenant_id = $1 AND product_id = $2 AND COALESCE(quantity, 0) <> 0 LIMIT 1`,
        [user.tenant_id, productId]
      );
      const qtyResult = await client.query(
        `SELECT 1 FROM product_units
 WHERE tenant_id = $1 AND product_id = $2 AND COALESCE(quantity, 0) <> 0 LIMIT 1`,
        [user.tenant_id, productId]
      );
      if (
        logResult.rows.length > 0 ||
        stockResult.rows.length > 0 ||
        qtyResult.rows.length > 0
      ) {
        const err = new Error('لا يمكن تغيير وحدة الأساس بعد وجود مخزون أو حركات');
        err.statusCode = 409;
        err.code = 'base_unit_locked';
        throw err;
      }

      const factorNew = Number(targetResult.rows[0].conversion_factor) > 0
        ? Number(targetResult.rows[0].conversion_factor)
        : 1;
      const oldCostRes = await client.query(
        `SELECT COALESCE(weighted_avg_cost, 0)::numeric AS cost
           FROM products
          WHERE id = $1 AND tenant_id = $2`,
        [productId, user.tenant_id]
      );
      const oldBaseCost = Number(oldCostRes.rows[0]?.cost) || 0;

      await client.query(`SET LOCAL app.allow_base_swap = 'on'`);

      await client.query(
        `UPDATE product_units
 SET is_base = false, updated_at = NOW()
 WHERE product_id = $1 AND tenant_id = $2 AND is_base = true`,
        [productId, user.tenant_id]
      );

      await client.query(
        `UPDATE product_units
 SET conversion_factor = CASE WHEN unit_id = $3 THEN 1 ELSE conversion_factor / $4 END,
 quantity = 0,
 is_base = (unit_id = $3),
 updated_at = NOW()
 WHERE product_id = $1 AND tenant_id = $2`,
        [productId, user.tenant_id, targetUnitId, factorNew]
      );

      await setAverageCost(
        client,
        user.tenant_id,
        productId,
        oldBaseCost * factorNew
      );

      return {
        changed: true,
        unit_id: targetUnitId,
        conversion_factor: factorNew,
      };
    });

    await req.audit({
      action: 'update',
      tableName: 'product_units',
      recordId: productId,
      newData: result,
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code || 'business_error',
        message: err.message,
      });
    }
    console.error('PUT /products/rls/:id/base-unit error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/products/rls/:id — حذف منتج (مع RLS)
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const result = await queryAsUser(
      user,
      `DELETE FROM products WHERE id = $1 RETURNING *`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Product not found or access denied' });
    }

    await req.audit({
      action: 'delete',
      tableName: 'products',
      recordId: result.rows[0].id,
      oldData: result.rows[0],
    });

    res.json({ ok: true, deleted: result.rows[0] });
  } catch (err) {
    console.error('DELETE /products/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;