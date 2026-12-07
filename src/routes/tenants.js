// ═══════════════════════════════════════════════
//  src/routes/tenants.js
//  بيانات المحلات — قراءة آمنة + تعديل محدود
//
//  🔧 إضافة: PUT /api/tenants/rls/:id
//  ✅ tenants.name = المصدر الرسمي لاسم المتجر
//  ✅ store_admin / store_manager يعدّلون محّلهم فقط
//  ✅ المطوّر يعدّل أي محل
//  ✅ الحقول المسموحة: name, phone, address, email
// ═══════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');

const router = express.Router();
router.use(auditMiddleware);

// الحقول التي يسمح بتعديلها من شاشة الإعدادات
const TENANT_EDITABLE_FIELDS = ['name', 'phone', 'address', 'email', 'logo'];
const TENANT_EDIT_ROLES = ['store_admin', 'store_manager'];

// ═══════════════════════════════════════════════
//  ⚠️ مهم: /rls/list يجب أن يأتي قبل /rls/:id
// ═══════════════════════════════════════════════

// ═══════════════════════════════════════════════
//  GET /api/tenants/rls/list — قائمة كل tenants
//  ✅ يدعم فلترة ids (مفصولة بفاصلة)
//  ✅ يستخدم pool مباشرة (للمطور — بدون RLS)
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { ids } = req.query;

    let query = `
      SELECT 
        id, name, email, is_active,
        subscription_plan, subscription_status, created_at
      FROM tenants
      WHERE 1=1
    `;
    const params = [];

    if (ids) {
      const idList = ids.split(',').filter(Boolean);
      if (idList.length > 0) {
        params.push(idList);
        query += ` AND id = ANY($${params.length}::uuid[])`;
      }
    }

    query += ` ORDER BY name LIMIT 200`;

    // ✅ pool مباشرة (بدون RLS) — للمطور
    const result = await pool.query(query, params);

    res.json({
      ok: true,
      count: result.rows.length,
      data: result.rows,
    });
  } catch (err) {
    console.error('GET /tenants/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/tenants/rls/:id — tenant واحد (آمن)
//  ⚠️ يجب أن يأتي AFTER /rls/list
// ═══════════════════════════════════════════════
router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    // حماية: لا يرى إلا tenant نفسه (إلا المطور)
    if (user.role !== 'developer' && user.tenant_id !== req.params.id) {
      return res.status(403).json({ ok: false, error: 'Access denied' });
    }

    const result = await queryAsUser(
      user,
      `SELECT 
         id, name, email, phone, address, logo, subdomain,
         is_active, subscription_plan, subscription_status,
         subscription_started_at, subscription_expires_at,
         organization_id, created_at, updated_at
       FROM tenants
       WHERE id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Tenant not found' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /tenants/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/tenants/rls/:id — تعديل بيانات المحل
//  body: { name?, phone?, address?, email? }
//  ✅ tenants.name = المصدر الرسمي لاسم المتجر
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const isDeveloper = user.role === 'developer';
    const isOwnTenant =
      TENANT_EDIT_ROLES.includes(user.role) &&
      String(user.tenant_id) === String(req.params.id);

    if (!isDeveloper && !isOwnTenant) {
      return res.status(403).json({
        ok: false,
        error: 'forbidden_scope',
        message: 'لا يمكن تعديل بيانات محل آخر',
      });
    }

    const body = req.body || {};

    // 🔒 الاسم: المطوّر فقط (المالك يعيد التسمية عبر مسار الفرع)
    if (body.name !== undefined && !isDeveloper) {
      return res.status(403).json({
        ok: false,
        error: 'tenant_name_locked',
        message: 'اسم المحل يُعدَّل من لوحة المطوّر أو عبر مسار الفرع للمالك',
      });
    }
    const updates = [];
    const values = [];

    for (const field of TENANT_EDITABLE_FIELDS) {
      if (body[field] === undefined) continue;

      const raw = body[field];
      if (raw !== null && typeof raw !== 'string' && typeof raw !== 'number') {
        return res.status(400).json({ ok: false, error: `invalid_${field}` });
      }

      let value = raw === null ? null : String(raw).trim();

      // الاسم لا يجوز أن يكون فارغًا
      if (field === 'name' && (!value || value.length < 2)) {
        return res.status(400).json({
          ok: false,
          error: 'name_required',
          message: 'اسم المتجر مطلوب (حرفان على الأقل)',
        });
      }

      if (value === '') value = null;

      values.push(value);
      updates.push(`${field} = $${values.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ ok: false, error: 'no_valid_fields' });
    }

    updates.push('updated_at = NOW()');
    values.push(req.params.id);

    const result = await queryAsUser(
      user,
      `UPDATE tenants SET ${updates.join(', ')}
       WHERE id = $${values.length}
       RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Tenant not found' });
    }

    try {
      if (typeof req.audit === 'function') {
        await req.audit({
          action: 'update',
          tableName: 'tenants',
          recordId: req.params.id,
          newData: result.rows[0],
        });
      }
    } catch (auditErr) {
      console.warn('⚠️ audit failed (non-fatal):', auditErr.message);
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /tenants/rls/:id error:', err.message);
    if (err.code === '42501') {
      return res.status(403).json({
        ok: false,
        error: 'tenant_name_locked',
        message: 'اسم المحل محمي — يُعدَّل من لوحة المطوّر أو مسار الفرع',
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
