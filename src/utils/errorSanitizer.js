// ═══════════════════════════════════════════════
//  src/utils/errorSanitizer.js
//  توحيد شكل الأخطاء وإخفاء التفاصيل الداخلية
// ═══════════════════════════════════════════════

// أكواد 5xx مسموح إظهارها للعميل (لا تكشف تفاصيل داخلية)
const SAFE_SERVER_CODES = new Set([
  'internal_server_error',
  'database_unavailable',
  'storage_error',
  'backup_failed',
  'server_error',
  'service_unavailable',
]);

const SAFE_MESSAGE = 'حدث خطأ داخلي في الخادم';

/**
 * يحوّل جسم استجابة 5xx إلى شكل آمن وموحّد
 */
function buildSafeErrorBody(body, status, requestId) {
  const rawCode = body && typeof body.error === 'string' ? body.error : null;
  const code = rawCode && SAFE_SERVER_CODES.has(rawCode) ? rawCode : 'internal_server_error';

  return {
    ok: false,
    error: code,
    message: SAFE_MESSAGE,
    ...(requestId ? { request_id: requestId } : {}),
  };
}

/**
 * هل النص يبدو رسالة داخلية (SQL / مكدس / شبكة)؟
 * تُستخدم للفحص في الاختبارات وللتسجيل فقط — القرار مبني على الحالة.
 */
function looksInternal(message) {
  if (typeof message !== 'string') return false;

  const patterns = [
    /relation ".*" does not exist/i,
    /column ".*" does not exist/i,
    /duplicate key value violates unique constraint/i,
    /violates foreign key constraint/i,
    /invalid input syntax for type/i,
    /syntax error at or near/i,
    /permission denied for (table|relation|sequence|schema|database)/i,
    /current transaction is aborted/i,
    /password authentication failed/i,
    /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EPIPE/i,
    /^\s*at\s+.+:\d+:\d+/m,
  ];

  return patterns.some((re) => re.test(message));
}

module.exports = {
  SAFE_SERVER_CODES,
  SAFE_MESSAGE,
  buildSafeErrorBody,
  looksInternal,
};
