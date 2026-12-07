// src/middleware/permissions.js
// ═══════════════════════════════════════════════════════════
//  🔐 فرض الصلاحيات الديناميكية على الخادم
//
//  المصدر: settings.role_permissions لكل متجر
//  - developer: يتجاوز كل شيء
//  - store_admin: يتجاوز (صلاحيات كاملة داخل متجره)
//  - بقية الأدوار: تُقرأ من التجاوزات، وإن لم توجد → الوضع القديم (سماح)
//  - القدرات الحرجة لا تُمنح أبدًا (employees/settings/audit/role_manager)
// ═══════════════════════════════════════════════════════════

const dbService = require('../db-service');

const TTL_MS = 30_000;
const cache = new Map(); // tenantId -> { at, map }

const CRITICAL = new Set(['employees', 'settings', 'audit', 'role_manager']);

const BYPASS_ROLES = new Set(['developer', 'store_admin', 'trial_store_admin']);

async function loadTenantPermissions(tenantId) {
  if (!tenantId) return {};

  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.map;

  try {
    const { rows } = await dbService.query(
      `SELECT value FROM settings
       WHERE tenant_id = $1 AND key = 'role_permissions'
       LIMIT 1`,
      [tenantId]
    );

    let map = {};
    try {
      map = rows[0]?.value ? JSON.parse(rows[0].value) : {};
    } catch {
      map = {};
    }

    cache.set(tenantId, { at: Date.now(), map });
    return map;
  } catch (err) {
    console.error('⚠️ permissions load failed:', err.message);
    return {};
  }
}

function invalidateTenantPermissions(tenantId) {
  if (tenantId) cache.delete(tenantId);
}

async function can(user, permission) {
  if (!user?.sub) return false;
  if (BYPASS_ROLES.has(user.role)) return true;
  if (user.role === 'developer') return true;

  // القدرات الحرجة محظورة دائمًا على غير المطوّر/مدير المتجر
  if (CRITICAL.has(permission)) return false;

  const map = await loadTenantPermissions(user.tenant_id);
  const roleMap = map?.[user.role];

  // لم يُضبط شيء لهذا الدور بعد ⇒ التوافق القديم (سماح)
  if (!roleMap || typeof roleMap !== 'object') return true;

  if (Object.prototype.hasOwnProperty.call(roleMap, permission)) {
    return Boolean(roleMap[permission]);
  }

  // قدرة غير مشمولة في الكتالوج ⇒ التوافق القديم (سماح)
  return true;
}

function requirePermission(permission) {
  return async (req, res, next) => {
    try {
      if (!req.user?.sub) {
        return res.status(401).json({ ok: false, error: 'Authentication required' });
      }

      const allowed = await can(req.user, permission);
      if (!allowed) {
        return res.status(403).json({
          ok: false,
          error: 'forbidden',
          permission,
          message: 'ليست لديك صلاحية لهذا الإجراء',
        });
      }

      return next();
    } catch (err) {
      console.error('requirePermission error:', err.message);
      return res.status(500).json({ ok: false, error: 'internal_server_error' });
    }
  };
}

function requireAnyPermission(permissions = []) {
  return async (req, res, next) => {
    try {
      if (!req.user?.sub) {
        return res.status(401).json({ ok: false, error: 'Authentication required' });
      }

      for (const permission of permissions) {
        if (await can(req.user, permission)) return next();
      }

      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        permissions,
        message: 'ليست لديك صلاحية لهذا الإجراء',
      });
    } catch (err) {
      console.error('requireAnyPermission error:', err.message);
      return res.status(500).json({ ok: false, error: 'internal_server_error' });
    }
  };
}

// مرتجعات: الصلاحية حسب نوع المرتجع في الطلب
function requireReturnPermission() {
  return (req, res, next) => {
    const type = String(
      req.body?.type || req.body?.return_type || ''
    ).toLowerCase();

    const permission = type.includes('purchase')
      ? 'purchase_return'
      : 'sales_return';

    return requirePermission(permission)(req, res, next);
  };
}

module.exports = {
  requirePermission,
  requireAnyPermission,
  requireReturnPermission,
  can,
  invalidateTenantPermissions,
  loadTenantPermissions,
};
