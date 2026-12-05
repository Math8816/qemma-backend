// ═══════════════════════════════════════════════
//  src/middleware/rlsContext.js
//  يضع هوية المستخدم في سياق الطلب، وينهي معاملة
//  RLS (COMMIT عند النجاح / ROLLBACK عند الإجهاض)
// ═══════════════════════════════════════════════

const { als, finalizeRequest } = require('../db');

function rlsContext(req, res, next) {
  const store = {
    user: req.user || null,
    requestId: req.id || null,
    path: req.originalUrl,
    tx: null,
    txPromise: null,
    finalized: false,
  };

  res.on('finish', () => {
    finalizeRequest(store, false);
  });

  res.on('close', () => {
    if (!res.writableEnded) finalizeRequest(store, true);
  });

  als.run(store, next);
}

module.exports = rlsContext;
