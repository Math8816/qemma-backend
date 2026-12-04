// ═══════════════════════════════════════════════
//  src/middleware/errorEnvelope.js
//  غلاف موحّد لكل الاستجابات:
//  - يضيف request_id
//  - يحذف أي تفاصيل داخلية من ردود 5xx
//  - يسجّل الرسالة الأصلية في السجلات فقط
// ═══════════════════════════════════════════════

const logger = require('../utils/logger');
const { buildSafeErrorBody, looksInternal } = require('../utils/errorSanitizer');

function errorEnvelope(req, res, next) {
  const originalJson = res.json.bind(res);
  const allowDetails = process.env.ALLOW_ERROR_DETAILS === 'true';

  res.json = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return originalJson(body);
    }

    // ─── 5xx: أخفِ التفاصيل دائمًا (إلا عند طلب صريح للتطوير) ───
    if (res.statusCode >= 500 && !allowDetails) {
      const original = body.error || body.message;
      logger.error('sanitized_server_error', {
        request_id: req.id,
        status: res.statusCode,
        path: req.originalUrl,
        method: req.method,
        original_message: typeof original === 'string' ? original.slice(0, 500) : undefined,
        internal: looksInternal(String(original)),
      });

      return originalJson(buildSafeErrorBody(body, res.statusCode, req.id));
    }

    // ─── 4xx: أضف request_id فقط ───
    if (res.statusCode >= 400 && !body.request_id) body.request_id = req.id;
    return originalJson(body);
  };

  next();
}

module.exports = errorEnvelope;
