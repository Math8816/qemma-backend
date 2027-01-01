require('dotenv').config(); // ضروري!

const jwt = require('jsonwebtoken');
const pool = require('../db-service');
const {
  isSessionAbsoluteExpired,
  isSessionIdleExpired,
} = require('../services/authPolicy');

const JWT_SECRET = process.env.JWT_SECRET || 'qemma-local-dev-secret';

// Short-lived cache of session validation so every API request does not hammer
// the session table, while revocation remains near-immediate (max ~5 seconds).
const SESSION_CACHE_TTL_MS = 5 * 1000;
const SESSION_TOUCH_THROTTLE_MS = 60 * 1000;
const sessionCache = new Map();
const lastSessionTouch = new Map();

function pruneSessionCache(now = Date.now()) {
  if (sessionCache.size < 2000) return;
  for (const [key, entry] of sessionCache.entries()) {
    if (!entry || entry.expiresAt <= now) sessionCache.delete(key);
  }
}

function touchSession(sessionId) {
  if (!sessionId) return;
  const now = Date.now();
  const last = lastSessionTouch.get(sessionId) || 0;
  if (now - last < SESSION_TOUCH_THROTTLE_MS) return;
  lastSessionTouch.set(sessionId, now);
  pool
    .query(
      `UPDATE user_sessions
          SET last_seen_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId]
    )
    .catch((err) => console.warn('session touch failed:', err.message));
}

async function resolveSessionUser(payload) {
  // Temporary JWTs (password reset, 2FA pending) are signed with the same
  // secret but are NOT API access tokens.
  if (!payload || payload.purpose || !payload.role) return null;

  if (!payload.sid) {
    // Legacy/trial access tokens created before session tracking. They expire
    // within their original TTL; new tokens always include a session id.
    return payload;
  }
  if (!payload.sub) return null;

  const cacheKey = `${payload.sid}:${payload.sub}`;
  const now = Date.now();
  const cached = sessionCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }

  const { rows } = await pool.query(
    `SELECT s.id, s.last_seen_at, s.absolute_expires_at, s.revoked_at,
            u.email, u.role, u.tenant_id, u.organization_id, u.is_active
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.user_id = $2
      LIMIT 1`,
    [payload.sid, payload.sub]
  );

  const row = rows[0];
  const valid =
    row &&
    !row.revoked_at &&
    row.is_active !== false &&
    !isSessionAbsoluteExpired(row, now) &&
    !isSessionIdleExpired(row, row.role, now);

  let user = null;
  if (valid) {
    user = {
      ...payload,
      sid: row.id,
      email: row.email,
      role: row.role,
      tenant_id: row.tenant_id,
      organization_id: row.organization_id,
      is_active: row.is_active,
    };
    touchSession(row.id);
  }

  sessionCache.set(cacheKey, {
    user,
    userId: payload.sub,
    expiresAt: now + SESSION_CACHE_TTL_MS,
  });
  pruneSessionCache(now);
  return user;
}

async function optionalAuth(req, _res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.replace('Bearer ', '').trim();

  req.authChecked = true;
  if (!token) {
    req.user = null;
    return next();
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = await resolveSessionUser(payload);
  } catch (err) {
    req.user = null;
  }

  return next();
}

async function requireAuth(req, res, next) {
  if (req.authChecked) {
    if (req.user) return next();
    return res.status(401).json({ ok: false, error: 'invalid_token' });
  }

  const auth = req.headers.authorization || '';
  const token = auth.replace('Bearer ', '').trim();

  if (!token) {
    return res.status(401).json({ ok: false, error: 'Missing token' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = await resolveSessionUser(payload);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'invalid_token' });
    }
    req.user = user;
    next();
  } catch (err) {
    // لا نكشف سبب فشل التوكن
    res.status(401).json({ ok: false, error: 'invalid_token' });
  }
}

function invalidateSessionCache(sessionId) {
  if (!sessionId) return;
  for (const [key, entry] of sessionCache.entries()) {
    if (entry?.user?.sid === sessionId || key.startsWith(`${sessionId}:`)) {
      sessionCache.delete(key);
    }
  }
  lastSessionTouch.delete(sessionId);
}

function invalidateUserSessionsCache(userId) {
  if (!userId) return;
  for (const [key, entry] of sessionCache.entries()) {
    if (entry?.userId === userId || entry?.user?.sub === userId) {
      sessionCache.delete(key);
    }
  }
}

function clearSessionCache() {
  sessionCache.clear();
  lastSessionTouch.clear();
}

module.exports = {
  optionalAuth,
  requireAuth,
  JWT_SECRET,
  resolveSessionUser,
  invalidateSessionCache,
  invalidateUserSessionsCache,
  clearSessionCache,
};
