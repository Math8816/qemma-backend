// ═══════════════════════════════════════════════════════════════
//  src/middleware/maintenance.js  —  (جديد)
//  🔧 وضع الصيانة — فرض حقيقي من admin_settings
//
//  التركيب في app.js (بعد تحليل التوكن):
//    const { optionalAuth } = require('./middleware/auth');
//    app.use(optionalAuth);
//    app.use(require('./middleware/maintenance'));
//
//  ✅ استثناءات: /api/auth · /api/health · /api/version
//  ✅ المطوّر يمرّ دائمًا
//  ✅ 503 مع رسالة واضحة
// ═══════════════════════════════════════════════════════════════

const { getPlatformSettings } = require('../services/platformSettings');

const EXEMPT_PREFIXES = [
  '/api/auth',
  '/auth',          // ← المسار الفعلي في server.js (/auth/v1/…)
  '/api/health',
  '/health',
  '/db-check',
  '/api/version',
  '/storage',       // الملفات المرفوعة (شعارات) تبقى متاحة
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

      // المطوّر يمرّ دائمًا (req.user من optionalAuth)
      if (req.user && req.user.role === 'developer') return next();

      return res.status(503).json({
        ok: false,
        error: 'maintenance_mode',
        message:
          'المنصة في وضع الصيانة حاليًا. يرجى المحاولة بعد قليل.',
      });
    })
    .catch(next);
};
