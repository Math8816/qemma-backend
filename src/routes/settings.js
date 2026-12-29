// ═══════════════════════════════════════════════════════════════
//  src/routes/settings.js  —  (المرحلة 1+2)
//  واجهة موحّدة للإعدادات: GET (قراءة مجمّعة) + PATCH (كتابة ذرّية)
//
//  التركيب في app.js:
//    app.use('/api/settings', require('./routes/settings'));
// قبل هذا المسار يجب أن يكون optionalAuth مُطبَّقًا (ل req.user)
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const { optionalAuth } = require('../middleware/auth');
const { getSettings, updateSettings } = require('../services/settings/settingsService');
const { CURRENCIES } = require('../services/settings/registry');

const router = express.Router();

const TENANT_ROLES = ['store_admin', 'store_manager', 'employee', 'accountant', 'inventory_manager'];
const ORG_ROLES = ['owner', 'org_admin', 'org_accountant'];

function requireAuth(req, res) {
  if (!req.user?.sub) {
    res.status(401).json({ ok: false, error: 'Authentication required' });
    return false;
  }
  return true;
}

function resolveScope(req) {
  const requested = String(req.query.scope || req.body?.scope || '').toLowerCase();
  if (requested) return requested;

  const role = req.user?.role;
  if (role === 'developer') return 'platform';
  if (ORG_ROLES.includes(role)) return 'organization';
  return 'tenant';
}

function authorize(scope, req, res) {
  const user = req.user;
  const role = user?.role;

  if (scope === 'platform') {
    if (role !== 'developer') {
      res.status(403).json({ ok: false, error: 'forbidden_scope' });
      return false;
    }
    return true;
  }

  if (scope === 'tenant') {
    const targetId = req.query.tenant_id || req.body?.tenant_id || user.tenant_id;
    if (!targetId) {
      res.status(400).json({ ok: false, error: 'tenant_id_required' });
      return false;
    }
    if (role !== 'developer' && String(targetId) !== String(user.tenant_id)) {
      res.status(403).json({ ok: false, error: 'forbidden_scope' });
      return false;
    }
    // مالك السلسلة يقرأ إعدادات محله؟ نسمح بالقراءة فقط
    if (req.method !== 'GET' && role !== 'developer' && !TENANT_ROLES.includes(role)) {
      res.status(403).json({ ok: false, error: 'forbidden_scope' });
      return false;
    }
    return true;
  }

  if (scope === 'organization') {
    const targetId =
      req.query.organization_id || req.body?.organization_id || user.organization_id;
    if (!targetId) {
      res.status(400).json({ ok: false, error: 'organization_id_required' });
      return false;
    }
    if (role !== 'developer' && String(targetId) !== String(user.organization_id)) {
      res.status(403).json({ ok: false, error: 'forbidden_scope' });
      return false;
    }
    if (req.method !== 'GET' && role !== 'developer' && !ORG_ROLES.includes(role)) {
      res.status(403).json({ ok: false, error: 'forbidden_scope' });
      return false;
    }
    return true;
  }

  res.status(400).json({ ok: false, error: 'invalid_scope' });
  return false;
}

function sendError(res, err) {
  const status = err.statusCode || (err.code === '42501' ? 403 : 500);
  if (status >= 500) console.error('settings route error:', err.message);

  return res.status(status).json({
    ok: false,
    error:
      err.code === '42501'
        ? 'forbidden_rls'
        : err.code || (status >= 500 ? 'internal_server_error' : 'invalid_request'),
    message:
      err.code === '42501'
        ? 'صلاحيات قاعدة البيانات لا تسمح بهذا التعديل'
        : err.message,
    ...(err.details && { details: err.details }),
  });
}

// ═══════════════════════════════════════════════════════════════
//  GET /api/settings/team-menus — قوائم المساعدين الفعلية
//  (بدون كشف باقي الإعدادات)
// ═══════════════════════════════════════════════════════════════
router.get('/team-menus', optionalAuth, async (req, res) => {
  try {
    if (!req.user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const role = req.user.role;
    const PLATFORM_TEAM = ['dev_assistant', 'support', 'auditor'];
    const OWNER_TEAM = ['org_admin', 'org_accountant'];

    if (PLATFORM_TEAM.includes(role)) {
      const { getPlatformSettings } = require('../services/platformSettings');
      const settings = await getPlatformSettings();
      return res.json({
        ok: true,
        data: {
          role,
          visible: settings?.teamRolePermissions?.[role]?.visible || null,
        },
      });
    }

    if (OWNER_TEAM.includes(role)) {
      if (!req.user.organization_id) {
        return res.json({ ok: true, data: { role, visible: null } });
      }

      const data = await getSettings('organization', {
        organizationId: req.user.organization_id,
      });

      return res.json({
        ok: true,
        data: {
          role,
          visible: data?.settings?.teamRolePermissions?.[role]?.visible || null,
        },
      });
    }

    return res.json({ ok: true, data: { role, visible: null } });
  } catch (err) {
    console.error('GET /settings/team-menus error:', err.message);
    return res.json({ ok: true, data: { visible: null } });
  }
});

// ═══════════════════════════════════════════════════════════════
//  GET /api/settings/public — للهبوط/الموبايل (بلا توكن)
// ═══════════════════════════════════════════════════════════════
router.get('/public', async (req, res) => {
  try {
    const { settings } = await getSettings('platform');
    const code = settings.currency || 'EGP';
    const meta = CURRENCIES[code] || CURRENCIES.EGP;

    res.json({
      ok: true,
      data: {
        siteName: settings.siteName,
        siteEmail: settings.siteEmail,
        contactPhone: settings.contactPhone,
        contactWhatsapp: settings.contactWhatsapp,
        contactAddress: settings.contactAddress,
        contactAddressEn: settings.contactAddressEn,
        currency: meta.code,
        currencySymbol: meta.ar,
        currencySymbolEn: meta.en,
        currencyDecimals: meta.decimals,
        effectiveCurrency: req.currency || null,
        planPrices: settings.planPrices || null,
        planConfig: settings.planConfig || null,
        themeColors: settings.themeColors || {},
      },
    });
  } catch (err) {
    // لا نُسقط صفحة الهبوط بسبب الإعدادات
    res.json({
      ok: true,
      data: {
        siteName: 'منصة القمة',
        siteEmail: '',
        contactPhone: '01065110800',
        contactWhatsapp: '01128623521',
        contactAddress: 'مصر',
        contactAddressEn: 'Egypt',
        currency: 'EGP',
        currencySymbol: CURRENCIES.EGP.ar,
        currencySymbolEn: CURRENCIES.EGP.en,
        currencyDecimals: CURRENCIES.EGP.decimals,
        effectiveCurrency: req.currency || null,
        themeColors: {},
      },
    });
  }
});

// ═══════════════════════════════════════════════════════════════
//  GET /api/settings?scope=platform|tenant|organization
// ═══════════════════════════════════════════════════════════════
router.get('/', optionalAuth, async (req, res) => {
  try {
    if (!requireAuth(req, res)) return;

    const scope = resolveScope(req);
    if (!authorize(scope, req, res)) return;

    const data = await getSettings(scope, {
      tenantId: req.query.tenant_id || req.user.tenant_id,
      organizationId: req.query.organization_id || req.user.organization_id,
    });

    res.json({ ok: true, ...data });
  } catch (err) {
    sendError(res, err);
  }
});

// ═══════════════════════════════════════════════════════════════
//  PATCH /api/settings
//  body: { scope?, tenant_id?, organization_id?, patch: {...} }
// ═══════════════════════════════════════════════════════════════
router.patch('/', optionalAuth, async (req, res) => {
  try {
    if (!requireAuth(req, res)) return;

    const scope = resolveScope(req);
    if (!authorize(scope, req, res)) return;

    const patch = req.body?.patch ?? req.body?.settings;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return res.status(400).json({ ok: false, error: 'invalid_patch' });
    }

    const data = await updateSettings(scope, patch, {
      tenantId: req.body?.tenant_id || req.user.tenant_id,
      organizationId: req.body?.organization_id || req.user.organization_id,
      user: req.user,
      audit: typeof req.audit === 'function' ? req.audit.bind(req) : null,
    });

    // إبطال كاش الصلاحيات بعد أي تعديل عليها
    if (scope === 'tenant' && patch?.role_permissions) {
      try {
        const { invalidateTenantPermissions } = require('../middleware/permissions');
        invalidateTenantPermissions(
          req.body?.tenant_id || req.user.tenant_id
        );
      } catch (err) {
        console.warn('permissions cache invalidate failed:', err.message);
      }
    }

    res.json({ ok: true, ...data });
  } catch (err) {
    sendError(res, err);
  }
});

module.exports = router;
