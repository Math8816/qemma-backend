// ═══════════════════════════════════════════════════════════════
//  src/routes/units.js  —  النسخة المعدّلة (دعم التحويل بين الوحدات)
//  ✅ RLS + Audit (كما الأصل)
//  ✅ معامل تحويل موجب إجباري
//  ✅ الوحدة الأساسية: واحدة لكل محل، ومعاملها = 1 دائمًا
//  ✅ منع تكرار الاسم/الرمز داخل المحل
//  ✅ نقطة /rls/base لمعرفة وحدة الأساس
//  ✅ حذف محمي (مستخدمة في product_units)
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');

const router = express.Router();
router.use(auditMiddleware);

// ═══════════════════════════════════════════════
//  🔧 أدوات مساعدة
// ═══════════════════════════════════════════════

/** معامل التحويل: رقم موجب فقط */
const normalizeFactor = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** تنظيف نص */
const clean = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * التحقق من تكرار الاسم أو الرمز داخل نفس المحل.
 * @returns اسم الوحدة المتعارضة أو null
 */
const findDuplicate = async (user, tenantId, name, symbol, excludeId = null) => {
  const params = [tenantId, name.toLowerCase()];
  let sql = `SELECT id, name, symbol FROM units
              WHERE tenant_id = $1
                AND (LOWER(TRIM(name)) = $2`;
  if (symbol) {
    params.push(symbol.toLowerCase());
    sql += ` OR (symbol IS NOT NULL AND LOWER(TRIM(symbol)) = $${params.length})`;
  }
  sql += ')';
  if (excludeId) {
    params.push(excludeId);
    sql += ` AND id <> $${params.length}`;
  }
  sql += ' LIMIT 1';

  const { rows } = await queryAsUser(user, sql, params);
  return rows[0] || null;
};

/**
 * التحقق من وجود وحدة أساس أخرى.
 * @returns صف الوحدة الأساسية الأخرى أو null
 */
const findOtherBase = async (user, tenantId, excludeId = null) => {
  const params = [tenantId];
  let sql = `SELECT id, name FROM units
              WHERE tenant_id = $1 AND is_base = true`;
  if (excludeId) {
    params.push(excludeId);
    sql += ` AND id <> $${params.length}`;
  }
  sql += ' LIMIT 1';

  const { rows } = await queryAsUser(user, sql, params);
  return rows[0] || null;
};

// ═══════════════════════════════════════════════
//  GET /api/units — كل الوحدات (بدون RLS)
// ═══════════════════════════════════════════════
router.get('/', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, symbol, type, conversion_factor, is_base,
              is_active, tenant_id, organization_id, created_at
       FROM units
       ORDER BY is_base DESC, name
       LIMIT 200`
    );
    res.json({ ok: true, count: rows.length, data: rows });
  } catch (err) {
    console.error('GET /units error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/units/rls/list — كل الوحدات (مع RLS)
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };

    const result = await queryAsUser(
      user,
      `SELECT id, name, symbol, type, conversion_factor, is_base,
              is_active, tenant_id, organization_id, created_at
       FROM units
       ORDER BY is_base DESC, name
       LIMIT 200`
    );

    res.json({
      ok: true,
      user: user.sub || 'anonymous',
      count: result.rows.length,
      data: result.rows,
    });
  } catch (err) {
    console.error('GET /units/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/units/rls/active — النشطة فقط
//  ⚠️ قبل /:id
// ═══════════════════════════════════════════════
router.get('/rls/active', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };

    const result = await queryAsUser(
      user,
      `SELECT id, name, symbol, type, conversion_factor, is_base,
              is_active, tenant_id, organization_id
       FROM units
       WHERE is_active = true
       ORDER BY is_base DESC, name`
    );

    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /units/rls/active error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/units/rls/base — وحدة الأساس للمحل
//  ⚠️ قبل /:id
// ═══════════════════════════════════════════════
router.get('/rls/base', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { rows } = await queryAsUser(
      user,
      `SELECT id, name, symbol, type, conversion_factor
         FROM units
        WHERE is_base = true
        ORDER BY created_at
        LIMIT 1`
    );

    if (rows.length === 0) {
      return res.status(404).json({
        ok: false,
        error: 'no_base_unit',
        message: 'لم تُعرَّف وحدة أساس بعد',
      });
    }

    res.json({ ok: true, data: rows[0] });
  } catch (err) {
    console.error('GET /units/rls/base error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/units/:id — وحدة واحدة
// ═══════════════════════════════════════════════
router.get('/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM units WHERE id = $1', [
      req.params.id,
    ]);

    if (rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Unit not found' });
    }

    res.json({ ok: true, data: rows[0] });
  } catch (err) {
    console.error('GET /units/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/units/rls — إنشاء (مع RLS)
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { name, symbol, type, conversion_factor, is_base, is_active } = req.body;

    const unitName = clean(name);
    const unitSymbol = clean(symbol);
    if (!unitName) {
      return res.status(400).json({ ok: false, error: 'name_required' });
    }

    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id_required' });
    }

    // 🔁 تكرار الاسم/الرمز
    const duplicate = await findDuplicate(user, tenantId, unitName, unitSymbol);
    if (duplicate) {
      return res.status(409).json({
        ok: false,
        error: 'duplicate_unit',
        message: `توجد وحدة بنفس الاسم أو الرمز: ${duplicate.name}`,
      });
    }

    // ⚖️ معامل التحويل
    let factor = normalizeFactor(conversion_factor ?? 1);
    if (factor === null) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_conversion_factor',
        message: 'معامل التحويل يجب أن يكون رقمًا أكبر من صفر',
      });
    }

    // 🎯 وحدة أساس واحدة فقط، ومعاملها 1
    if (is_base) {
      const otherBase = await findOtherBase(user, tenantId);
      if (otherBase) {
        return res.status(409).json({
          ok: false,
          error: 'base_unit_exists',
          message: `توجد وحدة أساس بالفعل: ${otherBase.name}`,
        });
      }
      factor = 1;
    }

    const result = await queryAsUser(
      user,
      `INSERT INTO units
         (name, symbol, type, conversion_factor, is_base, is_active,
          tenant_id, organization_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        unitName,
        unitSymbol || null,
        type || 'count',
        factor,
        Boolean(is_base),
        is_active !== false,
        tenantId,
        organizationId,
      ]
    );

    await req.audit({
      action: 'create',
      tableName: 'units',
      recordId: result.rows[0].id,
      newData: result.rows[0],
    });

    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('POST /units/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/units/rls/:id — تحديث (مع RLS)
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { id } = req.params;
    const {
      name, symbol, type, conversion_factor, is_base, is_active,
    } = req.body;

    const unitName = clean(name);
    const unitSymbol = clean(symbol);
    if (!unitName) {
      return res.status(400).json({ ok: false, error: 'name_required' });
    }

    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id_required' });
    }

    const oldResult = await queryAsUser(user, 'SELECT * FROM units WHERE id = $1', [id]);
    const old = oldResult.rows[0] || null;
    if (!old) {
      return res.status(404).json({ ok: false, error: 'Unit not found' });
    }

    // 🔁 تكرار الاسم/الرمز (باستثناء نفسها)
    const duplicate = await findDuplicate(user, tenantId, unitName, unitSymbol, id);
    if (duplicate) {
      return res.status(409).json({
        ok: false,
        error: 'duplicate_unit',
        message: `توجد وحدة بنفس الاسم أو الرمز: ${duplicate.name}`,
      });
    }

    // ⚖️ معامل التحويل
    let factor = normalizeFactor(conversion_factor ?? old.conversion_factor ?? 1);
    if (factor === null) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_conversion_factor',
        message: 'معامل التحويل يجب أن يكون رقمًا أكبر من صفر',
      });
    }

    // 🎯 وحدة أساس واحدة فقط، ومعاملها 1
    if (is_base) {
      const otherBase = await findOtherBase(user, tenantId, id);
      if (otherBase) {
        return res.status(409).json({
          ok: false,
          error: 'base_unit_exists',
          message: `توجد وحدة أساس بالفعل: ${otherBase.name}`,
        });
      }
      factor = 1;
    }

    const result = await queryAsUser(
      user,
      `UPDATE units
       SET name = $1, symbol = $2, type = $3,
           conversion_factor = $4, is_base = $5, is_active = $6,
           updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [
        unitName,
        unitSymbol || null,
        type || old.type || 'count',
        factor,
        Boolean(is_base),
        is_active !== false,
        id,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Unit not found or access denied' });
    }

    await req.audit({
      action: 'update',
      tableName: 'units',
      recordId: result.rows[0].id,
      oldData: old,
      newData: result.rows[0],
    });

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /units/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/units/rls/:id — حذف (مع RLS)
//  ⚠️ منع الحذف إن كانت الوحدة مستخدمة أو هي الأساس
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { id } = req.params;

    // 🎯 لا حذف لوحدة الأساس
    const baseCheck = await queryAsUser(
      user,
      'SELECT id, name, is_base FROM units WHERE id = $1',
      [id]
    );
    const unitRow = baseCheck.rows[0];
    if (!unitRow) {
      return res.status(404).json({ ok: false, error: 'Unit not found' });
    }
    if (unitRow.is_base) {
      return res.status(409).json({
        ok: false,
        error: 'base_unit_undeletable',
        message: 'لا يمكن حذف وحدة الأساس — عيّن وحدة أساس أخرى أولًا',
      });
    }

    // فحص ارتباط بـ product_units
    const countResult = await queryAsUser(
      user,
      'SELECT COUNT(*)::int AS count FROM product_units WHERE unit_id = $1',
      [id]
    );
    const usageCount = countResult.rows[0]?.count || 0;

    if (usageCount > 0) {
      return res.status(409).json({
        ok: false,
        error: 'unit_in_use',
        message: `لا يمكن حذف هذه الوحدة لأنها مستخدمة في ${usageCount} منتج`,
      });
    }

    const result = await queryAsUser(
      user,
      'DELETE FROM units WHERE id = $1 RETURNING *',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Unit not found or access denied' });
    }

    await req.audit({
      action: 'delete',
      tableName: 'units',
      recordId: result.rows[0].id,
      oldData: result.rows[0],
    });

    res.json({ ok: true, deleted: result.rows[0] });
  } catch (err) {
    console.error('DELETE /units/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;