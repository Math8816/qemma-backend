// ═══════════════════════════════════════════════════════════
//  Idempotency Middleware
//  يمنع تكرار العمليات عند إعادة الإرسال.
//  المفتاح مخزّن مركّبًا: المنشأة + المستخدم + المسار + مفتاح العميل
//  حتى لا تتصادم محلات/مستخدمون مختلفون على نفس المفتاح.
// ═══════════════════════════════════════════════════════════
const pool = require('../db');

const RETENTION = "30 days";

function storageKeyFor(req, rawKey) {
  const tenant = req.user?.tenant_id || 'no-tenant';
  const user = req.user?.sub || 'no-user';
  const route = `${req.baseUrl || ''}${req.path || ''}`;
  return `${tenant}:${user}:${req.method}:${route}:${rawKey}`;
}

function idempotencyMiddleware(req, res, next) {
  const rawKey = req.headers['idempotency-key'];

  if (!rawKey) return next();
  if (!req.user?.sub) return next();

  const storageKey = storageKeyFor(req, rawKey);
  const endpoint = `${req.method}${req.baseUrl || ''}${req.path || ''}`;

  pool.query(
    `SELECT response_data
       FROM idempotency_keys
      WHERE expires_at > NOW()
        AND (
          key = $1
          OR (key = $2 AND user_id = $3)
        )
      LIMIT 1`,
    [storageKey, rawKey, req.user.sub]
  ).then(({ rows }) => {
    if (rows.length > 0) {
      console.log(` Idempotency hit: ${rawKey}`);
      return res.status(200).json({
        ...rows[0].response_data,
        _idempotent: true,
      });
    }

    const originalJson = res.json.bind(res);

    res.json = function (data) {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        pool.query(
          `INSERT INTO idempotency_keys
 (key, user_id, tenant_id, endpoint, response_data, expires_at)
 VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '${RETENTION}')
 ON CONFLICT (key) DO NOTHING`,
          [
            storageKey,
            req.user.sub,
            req.user.tenant_id || null,
            endpoint,
            JSON.stringify(data),
          ]
        ).catch(err => console.error('Idempotency save error:', err.message));
      }
      return originalJson(data);
    };

    next();
  }).catch(err => {
    console.error('Idempotency check error:', err.message);
    next();
  });
}

module.exports = { idempotencyMiddleware };
