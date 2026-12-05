// ═══════════════════════════════════════════════
//  src/middleware/rlsContext.js
//  يضع هوية المستخدم في سياق الطلب حتى تستخدمها
//  استعلامات pool تلقائيًا (AsyncLocalStorage)
// ═══════════════════════════════════════════════

const { als } = require('../db');

function rlsContext(req, _res, next) {
  als.run(
    {
      user: req.user || null,
      requestId: req.id || null,
      path: req.originalUrl,
    },
    next
  );
}

module.exports = rlsContext;
