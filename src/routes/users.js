// ═══════════════════════════════════════════════
//  src/routes/users.js
//  User Management كامل (مع RLS + Audit + bcrypt)
// ═══════════════════════════════════════════════

const express = require('express');
const bcrypt = require('bcrypt'); // أو 'bcryptjs'
const pool = require('../db');
const servicePool = require('../db-service');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { requirePermission } = require('../middleware/permissions');
const {
  assertCanCreateUser,
  assertCanMutateUser,
  assertCanDeleteUser,
} = require('../middleware/authz');

const router = express.Router();

router.use(auditMiddleware);

// صلاحية إدارة المستخدمين: المطوّر ومساعده يتجاوزان (الحذف يبقى للمطوّر فقط)
const requireEmployeeOrAssistant = (req, res, next) => {
  if (['developer', 'dev_assistant'].includes(req.user?.role)) return next();
  return requirePermission('employees')(req, res, next);
};

// owner / org_admin يديران موظفي مؤسستهما (النطاق مفروض داخل assertCan*)
const requireEmployeeOrOrgRoles = (req, res, next) => {
  if (['developer', 'dev_assistant', 'owner', 'org_admin'].includes(req.user?.role)) {
    return next();
  }
  return requirePermission('employees')(req, res, next);
};

// ═══════════════════════════════════════════════
//  GET /api/users — فلترة حسب الدور + RLS
// ═══════════════════════════════════════════════
router.get('/', optionalAuth, requirePermission('employees'), async (req, res) => {
  try {
    const user = req.user;
    if (!user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    let whereClause = 'WHERE 1=1';
    const params = [];

    // ─── 1. فلترة حسب دور الطالب ───
    if (user.role === 'developer') {
      // Developer → كل المستخدمين
    } else if (['owner', 'org_admin', 'org_accountant'].includes(user.role)) {
      // Owner → مستخدمي سلسته
      if (user.organization_id) {
        params.push(user.organization_id);
        whereClause += ` AND organization_id = $${params.length}`;
      }
    } else if (['store_admin', 'store_manager'].includes(user.role)) {
      // Store Admin → موظفي فرعه فقط
      if (user.tenant_id) {
        params.push(user.tenant_id);
        whereClause += ` AND tenant_id = $${params.length}`;
      }

      // ⭐ استبعاد الأدوار الإدارية العليا
      whereClause += ` AND role NOT IN ('developer', 'owner', 'org_admin', 'org_accountant')`;
    } else {
      // باقي الأدوار → لا يرون أحد
      return res.json({ ok: true, count: 0, data: [] });
    }

    // ─── 2. فلترة اختيارية (Developer فقط) ───
    const { tenant_id, role, is_active } = req.query;

    if (tenant_id && user.role === 'developer') {
      params.push(tenant_id);
      whereClause += ` AND tenant_id = $${params.length}`;
    }

    if (role && user.role === 'developer') {
      params.push(role);
      whereClause += ` AND role = $${params.length}`;
    }

    if (is_active !== undefined) {
      params.push(is_active === 'true');
      whereClause += ` AND is_active = $${params.length}`;
    }

    // ─── 3. جلب البيانات ───
    const result = await queryAsUser(
      user,
      `SELECT id, email, full_name, phone, role, tenant_id, organization_id,
              is_active, invite_status, created_at
       FROM users
       ${whereClause}
       ORDER BY created_at DESC
       LIMIT 200`,
      params
    );

    res.json({
      ok: true,
      user: user.sub,
      count: result.rows.length,
      data: result.rows,
    });
  } catch (err) {
    console.error('GET /users error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/users/:id — مستخدم واحد
// ═══════════════════════════════════════════════
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };

    const result = await queryAsUser(
      user,
      `SELECT id, email, full_name, phone, role, tenant_id, organization_id, is_active, created_at
       FROM users WHERE id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found or access denied' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/users — إنشاء مستخدم (مع كلمة مرور)
// ═══════════════════════════════════════════════
router.post('/', optionalAuth, requirePermission('employees'), async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser || !currentUser.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { id, email, full_name, role, password, tenant_id, organization_id, is_active } = req.body;

    // ─── التحقق من المدخلات ───
    if (!id) {
      return res.status(400).json({ ok: false, error: 'id (UUID) is required' });
    }
    if (!email) {
      return res.status(400).json({ ok: false, error: 'email is required' });
    }
    if (!role) {
      return res.status(400).json({ ok: false, error: 'role is required' });
    }

    // ═══ فحص الصلاحية: من يمكنه إنشاء مَن ═══
    const finalTenantId = tenant_id || currentUser.tenant_id || null;
    const finalOrgId = organization_id || currentUser.organization_id || null;

    const authzError = assertCanCreateUser(currentUser, {
      role,
      tenant_id: finalTenantId,
      organization_id: finalOrgId,
    });
    if (authzError) {
      return res.status(authzError.status).json(authzError.body);
    }

    // ─── تشفير كلمة المرور (إن وُجدت) ───
    let passwordHash = null;
    if (password && password.trim().length > 0) {
      passwordHash = await bcrypt.hash(password, 10);
    }

    const result = await queryAsUser(
      currentUser,
      `INSERT INTO users (id, email, full_name, role, password_hash, tenant_id, organization_id, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, email, full_name, role, tenant_id, organization_id, is_active, created_at`,
      [
        id,
        email.toLowerCase().trim(),
        full_name || null,
        role,
        passwordHash,
        finalTenantId,
        finalOrgId,
        is_active !== undefined ? is_active : true,
      ]
    );

    await req.audit({
      action: 'create',
      tableName: 'users',
      recordId: result.rows[0].id,
      newData: result.rows[0],
    });

    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('POST /users error:', err.message);
    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'Email or ID already exists' });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/users/:id — تحديث بيانات المستخدم
// ═══════════════════════════════════════════════
// ═══════════════════════════════════════════════
//  PUT /api/users/me/password — تغيير كلمة المرور (ذاتي)
//  body: { current_password, new_password }
// ═══════════════════════════════════════════════
router.put('/me/password', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { current_password, new_password } = req.body || {};

    if (!current_password || !new_password) {
      return res.status(400).json({
        ok: false,
        error: 'password_fields_required',
        message: 'الكلمة الحالية والجديدة مطلوبتان',
      });
    }

    if (String(new_password).length < 8) {
      return res.status(400).json({
        ok: false,
        error: 'weak_password',
        message: 'كلمة المرور الجديدة 8 أحرف على الأقل',
      });
    }

    if (String(new_password) === String(current_password)) {
      return res.status(400).json({
        ok: false,
        error: 'same_password',
        message: 'الكلمة الجديدة يجب أن تختلف عن الحالية',
      });
    }

    const { rows } = await queryAsUser(
      user,
      `SELECT id, password_hash FROM users WHERE id = $1`,
      [user.sub]
    );

    if (rows.length === 0 || !rows[0].password_hash) {
      return res.status(400).json({
        ok: false,
        error: 'password_not_set',
        message: 'لا يمكن تغيير كلمة المرور لهذا الحساب',
      });
    }

    const matches = await bcrypt.compare(
      String(current_password),
      rows[0].password_hash
    );

    if (!matches) {
      return res.status(403).json({
        ok: false,
        error: 'invalid_current_password',
        message: 'كلمة المرور الحالية غير صحيحة',
      });
    }

    const hash = await bcrypt.hash(String(new_password), 10);

    await queryAsUser(
      user,
      `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [hash, user.sub]
    );

    // حساب التجربة: المصادقة من trial_signups، فيجب مزامنة كلمة المرور هناك أيضًا.
    await servicePool.query(
      `UPDATE trial_signups SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [hash, user.sub]
    );

    try {
      await req.audit({
        action: 'password_change',
        tableName: 'users',
        recordId: user.sub,
      });
    } catch (auditErr) {
      console.warn('⚠️ audit failed (non-fatal):', auditErr.message);
    }

    res.json({ ok: true, message: 'تم تغيير كلمة المرور' });
  } catch (err) {
    console.error('PUT /users/me/password error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

router.put('/:id', optionalAuth, async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser || !currentUser.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { email, full_name, role, is_active, password, phone } = req.body;

    // جلب البيانات القديمة
    const oldResult = await queryAsUser(
      currentUser,
      `SELECT id, email, full_name, phone, role, tenant_id, organization_id, is_active FROM users WHERE id = $1`,
      [req.params.id]
    );

    if (oldResult.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found or access denied' });
    }

    // ═══ فحص الصلاحية ═══
    // 🔓 الخدمة الذاتية: المستخدم يعدّل اسمه/هاتفه فقط
    const isSelf = String(currentUser.sub) === String(req.params.id);

    if (isSelf) {
      const forbidden = ['role', 'is_active', 'email', 'password'].filter(
        (k) => req.body[k] !== undefined
      );

      if (forbidden.length > 0) {
        return res.status(403).json({
          ok: false,
          error: 'forbidden_field',
          details: forbidden,
          message: 'يمكنك تعديل الاسم والهاتف فقط',
        });
      }
    } else {
      const authzError = assertCanMutateUser(currentUser, oldResult.rows[0], {
        role,
        is_active,
      });
      if (authzError) {
        return res.status(authzError.status).json(authzError.body);
      }
    }

    // بناء UPDATE ديناميكي
    const updates = [];
    const values = [];

    if (email) {
      values.push(email.toLowerCase().trim());
      updates.push(`email = $${values.length}`);
    }
    if (full_name !== undefined) {
      values.push(full_name);
      updates.push(`full_name = $${values.length}`);
    }
    if (role) {
      values.push(role);
      updates.push(`role = $${values.length}`);
    }
    if (is_active !== undefined) {
      values.push(is_active);
      updates.push(`is_active = $${values.length}`);
    }
    if (password !== undefined) {
      // كلمة المرور لا تُغيَّر من مسار الإدارة — استخدم /me/password
      return res.status(400).json({
        ok: false,
        error: 'use_password_endpoint',
        message: 'استخدم /api/users/me/password لتغيير كلمة المرور',
      });
    }

    if (phone !== undefined) {
      const cleanPhone = phone === null ? null : String(phone).trim().slice(0, 30);
      values.push(cleanPhone || null);
      updates.push(`phone = $${values.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ ok: false, error: 'No fields to update' });
    }

    values.push(req.params.id);

    const result = await queryAsUser(
      currentUser,
      `UPDATE users
       SET ${updates.join(', ')}, updated_at = NOW()
       WHERE id = $${values.length}
       RETURNING id, email, full_name, phone, role, tenant_id, organization_id, is_active, updated_at`,
      values
    );

    await req.audit({
      action: 'update',
      tableName: 'users',
      recordId: result.rows[0].id,
      oldData: oldResult.rows[0],
      newData: result.rows[0],
    });

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /users error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/users/:id/role — تغيير الدور فقط
// ═══════════════════════════════════════════════
router.put('/:id/role', optionalAuth, requirePermission('employees'), async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser || !currentUser.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { role } = req.body;
    if (!role) {
      return res.status(400).json({ ok: false, error: 'role is required' });
    }

    const oldResult = await queryAsUser(
      currentUser,
      `SELECT id, email, role FROM users WHERE id = $1`,
      [req.params.id]
    );

    if (oldResult.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }

    // ═══ فحص الصلاحية ═══
    const authzError = assertCanMutateUser(currentUser, oldResult.rows[0], { role });
    if (authzError) {
      return res.status(authzError.status).json(authzError.body);
    }

    const result = await queryAsUser(
      currentUser,
      `UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2
       RETURNING id, email, full_name, role, is_active`,
      [role, req.params.id]
    );

    await req.audit({
      action: 'update-role',
      tableName: 'users',
      recordId: req.params.id,
      oldData: { role: oldResult.rows[0].role },
      newData: { role },
    });

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /users/:id/role error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/users/:id/active — تفعيل/تعطيل
// ═══════════════════════════════════════════════
router.put('/:id/active', optionalAuth, requireEmployeeOrOrgRoles, async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser || !currentUser.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    // منع المستخدم من تعطيل نفسه
    if (currentUser.sub === req.params.id) {
      return res.status(400).json({ ok: false, error: 'لا يمكنك تعطيل حسابك الخاص' });
    }

    const { is_active } = req.body;
    if (typeof is_active !== 'boolean') {
      return res.status(400).json({ ok: false, error: 'is_active (boolean) is required' });
    }

    const targetResult = await queryAsUser(
      currentUser,
      `SELECT id, role, tenant_id, organization_id, is_active FROM users WHERE id = $1`,
      [req.params.id]
    );

    if (targetResult.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }

    // ═══ فحص الصلاحية ═══
    const authzError = assertCanMutateUser(currentUser, targetResult.rows[0], { is_active });
    if (authzError) {
      return res.status(authzError.status).json(authzError.body);
    }

    const result = await queryAsUser(
      currentUser,
      `UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2
       RETURNING id, email, full_name, role, is_active`,
      [is_active, req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }

    await req.audit({
      action: is_active ? 'activate' : 'deactivate',
      tableName: 'users',
      recordId: req.params.id,
      newData: { is_active },
    });

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('PUT /users/:id/active error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/users/:id — حذف مستخدم
// ═══════════════════════════════════════════════
router.delete('/:id', optionalAuth, requireEmployeeOrOrgRoles, async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser || !currentUser.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    // منع المستخدم من حذف نفسه
    if (currentUser.sub === req.params.id) {
      return res.status(400).json({ ok: false, error: 'لا يمكنك حذف حسابك الخاص' });
    }

    const targetResult = await queryAsUser(
      currentUser,
      `SELECT id, email, role, tenant_id, organization_id FROM users WHERE id = $1`,
      [req.params.id]
    );

    if (targetResult.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }

    // ═══ فحص الصلاحية ═══
    const authzError = assertCanDeleteUser(currentUser, targetResult.rows[0]);
    if (authzError) {
      return res.status(authzError.status).json(authzError.body);
    }

    const result = await queryAsUser(
      currentUser,
      `DELETE FROM users WHERE id = $1 RETURNING id, email, full_name, role`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }

    await req.audit({
      action: 'delete',
      tableName: 'users',
      recordId: result.rows[0].id,
      oldData: result.rows[0],
    });

    res.json({ ok: true, deleted: result.rows[0] });
  } catch (err) {
    console.error('DELETE /users error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;