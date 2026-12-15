// ═══════════════════════════════════════════════
//  src/middleware/authz.js
//  تفويض مركزي مبني على هرمية الأدوار
//  ✅ يطابق ضوابط trigger قاعدة البيانات
// ═══════════════════════════════════════════════

const ROLE_RANK = Object.freeze({
  developer: 100,
  dev_assistant: 95,
  owner: 90,
  org_admin: 80,
  org_accountant: 70,
  store_admin: 60,
  store_manager: 50,
  accountant: 40,
  inventory_manager: 30,
  employee: 20,
  trial_store_admin: 10,
});

const ORG_SCOPED_ROLES = new Set(['owner', 'org_admin', 'org_accountant']);

function roleRank(role) {
  return ROLE_RANK[role] ?? 0;
}

function isDeveloper(user) {
  return user?.role === 'developer';
}

function failure(status, error, message) {
  return { ok: false, status, body: { ok: false, error, message } };
}

// ─── Middleware: يتطلب مجموعة أدوار ───
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user?.sub) {
      return res.status(401).json({ ok: false, error: 'authentication_required' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }
    next();
  };
}

// ─── هل الهدف ضمن نطاق الفاعل؟ ───
function sameScope(actor, target) {
  if (isDeveloper(actor)) return true;
  if (actor?.role === 'dev_assistant') return true;

  if (ORG_SCOPED_ROLES.has(actor.role)) {
    return Boolean(actor.organization_id) &&
      actor.organization_id === target.organization_id;
  }

  if (actor.role === 'store_admin' || actor.role === 'store_manager') {
    return Boolean(actor.tenant_id) && actor.tenant_id === target.tenant_id;
  }

  // غيرهم لا يديرون أحدًا
  return false;
}

// ═══════════════════════════════════════════════
//  إنشاء مستخدم
// ═══════════════════════════════════════════════
function assertCanCreateUser(actor, { role, tenant_id, organization_id }) {
  if (!actor?.sub) return failure(401, 'authentication_required', 'مطلوب تسجيل الدخول');
  if (!ROLE_RANK[role]) return failure(400, 'invalid_role', 'دور غير معروف');

  if (isDeveloper(actor)) return null;

  if (roleRank(actor.role) <= roleRank(role)) {
    return failure(403, 'forbidden_role', 'لا يمكنك إنشاء مستخدم بدور مساوٍ أو أعلى من دورك');
  }

  const scopeOk =
    (organization_id && actor.organization_id === organization_id) ||
    (tenant_id && actor.tenant_id === tenant_id);

  if (!scopeOk) {
    return failure(403, 'forbidden_scope', 'لا يمكنك إنشاء مستخدم خارج نطاقك');
  }

  return null;
}

// ═══════════════════════════════════════════════
//  تعديل مستخدم
// ═══════════════════════════════════════════════
function assertCanMutateUser(actor, target, changes = {}) {
  const { role, is_active, tenant_id, organization_id } = changes;

  if (!actor?.sub) return failure(401, 'authentication_required', 'مطلوب تسجيل الدخول');
  if (!target) return failure(404, 'not_found', 'المستخدم غير موجود');

  if (isDeveloper(actor)) return null;

  // ─── تعديل الذات ───
  if (actor.sub === target.id) {
    if (role !== undefined && role !== target.role) {
      return failure(403, 'forbidden_self_escalation', 'لا يمكنك تغيير دورك بنفسك');
    }
    if (is_active !== undefined && is_active !== target.is_active) {
      return failure(403, 'forbidden_self_lock', 'لا يمكنك تغيير حالة حسابك بنفسك');
    }
    if (tenant_id !== undefined || organization_id !== undefined) {
      return failure(403, 'forbidden_scope', 'لا يمكنك نقل حسابك بين النطاقات');
    }
    return null;
  }

  if (!sameScope(actor, target)) {
    return failure(403, 'forbidden_scope', 'المستخدم خارج نطاقك');
  }

  if (roleRank(actor.role) <= roleRank(target.role)) {
    return failure(403, 'forbidden_rank', 'لا يمكنك تعديل مستخدم بدور مساوٍ أو أعلى من دورك');
  }

  if (role !== undefined) {
    if (!ROLE_RANK[role]) return failure(400, 'invalid_role', 'دور غير معروف');
    if (roleRank(actor.role) <= roleRank(role)) {
      return failure(403, 'forbidden_role', 'لا يمكنك منح دور مساوٍ أو أعلى من دورك');
    }
  }

  if (tenant_id !== undefined && tenant_id !== target.tenant_id) {
    return failure(403, 'forbidden_scope', 'نقل المستخدم بين الفروع يتطلب صلاحية developer');
  }
  if (organization_id !== undefined && organization_id !== target.organization_id) {
    return failure(403, 'forbidden_scope', 'نقل المستخدم بين المؤسسات يتطلب صلاحية developer');
  }

  return null;
}

// ═══════════════════════════════════════════════
//  حذف مستخدم
// ═══════════════════════════════════════════════
function assertCanDeleteUser(actor, target) {
  if (!actor?.sub) return failure(401, 'authentication_required', 'مطلوب تسجيل الدخول');
  if (!target) return failure(404, 'not_found', 'المستخدم غير موجود');

  if (isDeveloper(actor)) return null;

  if (actor.sub === target.id) {
    return failure(400, 'forbidden_self_delete', 'لا يمكنك حذف حسابك الخاص');
  }

  if (!sameScope(actor, target)) {
    return failure(403, 'forbidden_scope', 'المستخدم خارج نطاقك');
  }

  if (roleRank(actor.role) <= roleRank(target.role)) {
    return failure(403, 'forbidden_rank', 'لا يمكنك حذف مستخدم بدور مساوٍ أو أعلى من دورك');
  }

  return null;
}

module.exports = {
  ROLE_RANK,
  roleRank,
  isDeveloper,
  requireRole,
  sameScope,
  assertCanCreateUser,
  assertCanMutateUser,
  assertCanDeleteUser,
};
