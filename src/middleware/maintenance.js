// ═══════════════════════════════════════════════════════════════
//  src/middleware/maintenance.js
//  🔧 وضع الصيانة — فرض حقيقي من admin_settings
//
//  التركيب في app.js (بعد optionalAuth):
//    app.use(optionalAuth);
//    app.use(require('./middleware/maintenance'));
//
//  ✅ استثناءات: /api/auth · /api/settings/public · /api/health …
//  ✅ المطوّر يمرّ دائمًا
//  ✅ 503 مع رسالة واضحة
// ═══════════════════════════════════════════════════════════════

const { getPlatformSettings } = require('../services/platformSettings');

const EXEMPT_PREFIXES = [
  '/api/auth',
  '/auth',                 // المسار الفعلي (/auth/v1/…)
  '/api/settings/public',  // صفحة الهبوط/العملة/بيانات الاتصال
  '/api/sales-invoices/public', // روابط مشاركة الفواتير العامة
  '/api/ledger/public',         // روابط مشاركة كشوف الحساب العامة
  '/api/health',
  '/health',
  '/db-check',
  '/api/version',
  '/storage',              // الشعارات والملفات
];

function isExempt(path) {
  const p = String(path || '').toLowerCase();
  return EXEMPT_PREFIXES.some((prefix) => p.startsWith(prefix));
}

module.exports = function maintenance(req, res, next) {
  if (isExempt(req.path)) return next();

  getPlatformSettings()
    .then((settings) => {
      if (!settings.maintenanceMode) return next();

      // المطوّر يمرّ دائمًا
      if (req.user && req.user.role === 'developer') return next();

      return res.status(503).json({
        ok: false,
        error: 'maintenance_mode',
        error_description:
          'المنصة في وضع الصيانة حاليًا. يرجى المحاولة بعد قليل.',
      });
    })
    .catch(next);
};
