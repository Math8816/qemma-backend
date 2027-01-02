// ═══════════════════════════════════════════════════════════
//  src/routes/auth.js
//  Auth API — Backend-Only (بدون Supabase)
// Login + 2FA + Invites + Context كامل
// ═══════════════════════════════════════════════════════════

require('dotenv').config();
const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../db-service');
const { sendEmail } = require('../utils/mailer');
const { getPlatformSettings } = require('../services/platformSettings');
const { ensureDefaultTreasury } = require('../services/treasuryDefaults');
const { setTenantCountry } = require('../services/currency/currencyService');
const { normalizeCountry } = require('../services/currency/countries');
const { resolvePharmacyAccess } = require('../services/pharmacy/access');
const {
  ACCESS_TOKEN_TTL_SECONDS,
  LOGIN_FAILURE_DELAY_MS,
  getSessionPolicy,
  absoluteExpiryDate,
  isSessionIdleExpired,
  isSessionAbsoluteExpired,
} = require('../services/authPolicy');
const {
  isLoginLocked,
  recordLoginFailure,
  clearLoginFailures,
} = require('../services/loginAttempts');
const {
  invalidateSessionCache,
  invalidateUserSessionsCache,
} = require('../middleware/auth');
const {
  apiLimiter,
  loginIpLimiter,
  loginLimiter,
  refreshLimiter,
} = require('../middleware/rateLimit');

const {
  validate,
  signupSchema,
  loginSchema,
  recoverSchema,
  verifySchema,
  updatePasswordSchema,
} = require('../middleware/validation');

const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET || 'qemma-local-dev-secret';
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('qemma-invalid-password', 10);

// ═══════════════════════════════════════════════════════════
// Helper — كلمة مرور تجريبية (Trial + 4 أرقام) — مثل Trial1234
// ═══════════════════════════════════════════════════════════
function generateTrialPassword() {
  return `Trial${crypto.randomInt(1000, 10000)}`;
}

// ═══════════════════════════════════════════════════════════
// Helper — بناء context كامل للمستخدم
// ═══════════════════════════════════════════════════════════
async function buildUserContext(user) {
  const context = {
    plan: 'trial',
    subscription_status: 'active',
    subscription_expires_at: null,
    context_type: 'none',
    hq_tenant_id: null,
    organization: null,
    tenant: null,
    pharmacy_enabled: false,
  };

  const pharmacyAccess = await resolvePharmacyAccess({
    sub: user.id,
    role: user.role,
    tenant_id: user.tenant_id || null,
    organization_id: user.organization_id || null,
  });
  context.pharmacy_enabled = pharmacyAccess.allowed === true;

  const isOrgRole = ['owner', 'org_admin', 'org_accountant'].includes(user.role);

  // ─── 1. Owner / Org Roles → organization ───
  if (isOrgRole && user.organization_id) {
    const { rows: orgRows } = await pool.query(
      `SELECT id, name, plan, is_active, subscription_status,
 subscription_expires_at, max_branches, current_branches
 FROM organizations WHERE id = $1`,
      [user.organization_id]
    );

    if (orgRows.length > 0) {
      const org = orgRows[0];
      context.plan = org.plan || 'trial';
      context.subscription_status = org.subscription_status || 'active';
      context.subscription_expires_at = org.subscription_expires_at;
      context.context_type = 'organization';
      context.organization = {
        id: org.id,
        name: org.name,
        is_active: org.is_active,
        max_branches: org.max_branches,
        current_branches: org.current_branches,
      };

      // لو Owner + Standard/Standard_Plus → اجلب HQ tenant
      if (
        ['owner', 'org_admin'].includes(user.role) &&
        !['premium', 'enterprise'].includes(context.plan)
      ) {
        const { rows: hqRows } = await pool.query(
          `SELECT tenant_id FROM branches
 WHERE organization_id = $1 AND is_hq = true
 LIMIT 1`,
          [user.organization_id]
        );
        if (hqRows.length > 0) {
          context.hq_tenant_id = hqRows[0].tenant_id;
        }
      }

      return context;
    }
  }

  // ─── 2. Store Roles → tenant ───
  if (user.tenant_id) {
    const { rows: tenantRows } = await pool.query(
      `SELECT id, name, is_active, subscription_plan,
 subscription_status, subscription_expires_at
 FROM tenants WHERE id = $1`,
      [user.tenant_id]
    );

    if (tenantRows.length > 0) {
      const t = tenantRows[0];
      context.plan = t.subscription_plan || 'trial';
      context.subscription_status = t.subscription_status || 'active';
      context.subscription_expires_at = t.subscription_expires_at;
      context.context_type = 'tenant';
      context.tenant = {
        id: t.id,
        name: t.name,
        is_active: t.is_active,
      };
    }
  }

  return context;
}

// ═══════════════════════════════════════════════════════════
// Helper — بناء user object نظيف
// ═══════════════════════════════════════════════════════════
function buildUserObject(user) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    phone: user.phone || null,
    role: user.role,
    tenant_id: user.tenant_id || null,
    tenant_name: user.tenant_name || null,
    organization_id: user.organization_id || null,
    is_active: user.is_active !== false,
    invite_status: user.invite_status || 'accepted',
    created_at: user.created_at || null,
    pharmacy_enabled: user.pharmacy_enabled === true,
  };
}

// ═══════════════════════════════════════════════════════════
// Helper — الجلسات والرموز
// ═══════════════════════════════════════════════════════════
async function createSession(user, req) {
  const startedAt = new Date();
  const absoluteExpiresAt = absoluteExpiryDate(user.role, startedAt.getTime());
  const { rows } = await pool.query(
    `INSERT INTO user_sessions
       (user_id, started_at, last_seen_at, absolute_expires_at,
        ip_address, user_agent)
     VALUES ($1, $2, $2, $3, $4, $5)
     RETURNING *`,
    [
      user.id,
      startedAt,
      absoluteExpiresAt,
      req.ip || null,
      req.headers['user-agent'] || null,
    ]
  );
  return rows[0];
}

async function getSessionById(sessionId) {
  const { rows } = await pool.query(
    `SELECT * FROM user_sessions WHERE id = $1 LIMIT 1`,
    [sessionId]
  );
  return rows[0] || null;
}

function issueAccessToken(user, sessionId = null) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      tenant_id: user.tenant_id || null,
      organization_id: user.organization_id || null,
      ...(sessionId ? { sid: sessionId } : {}),
    },
    JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_TTL_SECONDS }
  );
}

async function issueRefreshToken(userId, req, sessionId, expiresAt) {
  const token = crypto.randomBytes(64).toString('hex');
  await pool.query(
    `INSERT INTO refresh_tokens
       (user_id, token, expires_at, session_id, user_agent, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      userId,
      token,
      expiresAt,
      sessionId || null,
      req.headers['user-agent'] || null,
      req.ip || null,
    ]
  );
  return { token, expiresAt };
}

function buildSessionMetadata(session, role) {
  return {
    session_id: session.id,
    absolute_expires_at: session.absolute_expires_at,
    idle_timeout_minutes: getSessionPolicy(role).idleMinutes,
  };
}

async function sessionMetaForRequest(req, role) {
  if (!req.user?.sid) return null;
  const session = await getSessionById(req.user.sid);
  if (!session) return null;
  return {
    ...buildSessionMetadata(session, role),
    started_at: session.started_at,
    last_seen_at: session.last_seen_at,
  };
}

async function buildAuthResponse(user, req, { session = null } = {}) {
  const activeSession = session || (await createSession(user, req));
  const accessToken = issueAccessToken(user, activeSession.id);
  const { token: refreshToken } = await issueRefreshToken(
    user.id,
    req,
    activeSession.id,
    activeSession.absolute_expires_at
  );
  const context = await buildUserContext(user);
  const userObject = buildUserObject(user);
  userObject.pharmacy_enabled = context.pharmacy_enabled === true;

  return {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    expires_at: new Date(
      Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000
    ).toISOString(),
    refresh_token: refreshToken,
    ...buildSessionMetadata(activeSession, user.role),
    user: userObject,
    context,
  };
}

// ═══════════════════════════════════════════════════════════
// Helper — فشل login موحّد + تأخير تدريجي + قفل مؤقت
// ═══════════════════════════════════════════════════════════
async function rejectInvalidLogin(email, res) {
  let failure = { attempts: 1, locked: false };
  try {
    failure = await recordLoginFailure(email);
  } catch (err) {
    console.error('recordLoginFailure error:', err.message);
  }

  const delay = Math.min(
    2000,
    LOGIN_FAILURE_DELAY_MS * Math.max(1, failure.attempts || 1)
  );
  if (delay > 0) {
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  if (failure.locked) {
    if (failure.retryAfterSeconds) {
      res.setHeader('Retry-After', String(failure.retryAfterSeconds));
    }
    return res.status(429).json({
      error: 'too_many_attempts',
      error_description: 'محاولات دخول كثيرة. حاول لاحقًا.',
    });
  }

  return res.status(400).json({
    error: 'invalid_grant',
    error_description: 'Invalid login credentials',
  });
}

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/token?grant_type=password
//  تسجيل دخول موحّد (يعمل لـ users + trial_signups)
// ═══════════════════════════════════════════════════════════
router.post(
  '/token',
  loginIpLimiter,
  loginLimiter,
  validate(loginSchema),
  async (req, res) => {
  const grantType = req.query.grant_type;
  if (grantType !== 'password') {
    return res.status(400).json({
      error: 'unsupported_grant_type',
      error_description: 'Only password grant is supported',
    });
  }

  const { email, password } = req.body || {};
  const normalizedEmail = email.toLowerCase().trim();

  try {
    const lock = await isLoginLocked(normalizedEmail);
    if (lock.locked) {
      if (lock.retryAfterSeconds) {
        res.setHeader('Retry-After', String(lock.retryAfterSeconds));
      }
      return res.status(429).json({
        error: 'too_many_attempts',
        error_description: 'محاولات دخول كثيرة. حاول لاحقًا.',
      });
    }

    // trial_signups هو المصدر الوحيد لحسابات التجربة؛ افحصه قبل users.
    const { rows: trialAccountRows } = await pool.query(
      `SELECT id FROM trial_signups WHERE email = $1 LIMIT 1`,
      [normalizedEmail]
    );
    const hasTrialAccount = trialAccountRows.length > 0;

    // ═══════════════════════════════════════════════════════
    //  1. محاولة users
    // ═══════════════════════════════════════════════════════
    const { rows: userRows } = await pool.query(
      `SELECT id, email, full_name, phone, role, tenant_id, organization_id,
 password_hash, is_active, invite_status
 FROM users WHERE email = $1`,
      [normalizedEmail]
    );

    if (userRows.length > 0 && !hasTrialAccount) {
      const user = userRows[0];

      // ─── فحص كلمة المرور + حالة الحساب (رسالة موحّدة) ───
      const passwordOk = await bcrypt.compare(
        password,
        user.password_hash || DUMMY_PASSWORD_HASH
      );
      if (!passwordOk || user.is_active === false || !user.password_hash) {
        return rejectInvalidLogin(normalizedEmail, res);
      }

      await clearLoginFailures(normalizedEmail);

      // ─── قبول الدعوة تلقائياً ───
      if (user.invite_status === 'pending') {
        await pool.query(
          `UPDATE users
 SET invite_status = 'accepted', last_login = NOW(), updated_at = NOW()
 WHERE id = $1`,
          [user.id]
        );
        user.invite_status = 'accepted';
      } else {
        await pool.query(
          `UPDATE users SET last_login = NOW() WHERE id = $1`,
          [user.id]
        );
      }

      // ═══════════════════════════════════════════════════════
      //  فحص 2FA
      // ═══════════════════════════════════════════════════════
      const { rows: twoFA } = await pool.query(
        `SELECT enabled FROM two_factor_auth WHERE user_id = $1`,
        [user.id]
      );

      const is2FAEnabled = twoFA.length > 0 && twoFA[0].enabled === true;

      if (is2FAEnabled) {
        const tempToken = jwt.sign(
          { sub: user.id, email: user.email, purpose: '2fa_pending' },
          JWT_SECRET,
          { expiresIn: '5m' }
        );

        return res.json({
          requires_2fa: true,
          temp_token: tempToken,
          message: 'Please enter your 2FA code',
        });
      }

      // ─── رد موحّد بدون 2FA ───
      const response = await buildAuthResponse(user, req);
      return res.json(response);
    }

    // ═══════════════════════════════════════════════════════
//  2. محاولة trial_signups
// ═══════════════════════════════════════════════════════
const { rows: trialRows } = await pool.query(
  `SELECT id, email, full_name, tenant_id, trial_ends_at, role, password_hash
 FROM trial_signups WHERE email = $1`,
  [normalizedEmail]
);

if (trialRows.length > 0) {
  const trial = trialRows[0];

  // ═══ 2.1 فحص انتهاء التجربة ═══
  const now = new Date();
  const trialEnd = new Date(trial.trial_ends_at);

  if (now >= trialEnd) {
    return res.status(403).json({
      error: 'trial_expired',
      error_description: 'انتهت فترة التجربة. يرجى الترقية للاستمرار.',
    });
  }

  // ═══ 2.2 فحص كلمة المرور ═══
  const passwordOk = await bcrypt.compare(
    password,
    trial.password_hash || DUMMY_PASSWORD_HASH
  );
  if (!passwordOk || !trial.password_hash) {
    return rejectInvalidLogin(normalizedEmail, res);
  }

  await clearLoginFailures(normalizedEmail);

  // ═══ 2.3 بناء كائن user مؤقت للـ trial ═══
  const trialUser = {
    id: trial.id,
    email: trial.email,
    full_name: trial.full_name,
    role: 'trial_store_admin',
    tenant_id: trial.tenant_id,
    organization_id: null,
    is_active: true,
    invite_status: 'accepted',
  };

  // ═══ 2.4 تسجيل آخر دخول ═══
  await pool.query(
    `UPDATE trial_signups SET updated_at = NOW() WHERE id = $1`,
    [trial.id]
  );

  // ═══ 2.5 جلسة + access_token + refresh_token ═══
  const trialSession = await createSession(trialUser, req);
  const accessToken = issueAccessToken(trialUser, trialSession.id);
  const trialRefresh = await issueRefreshToken(
    trialUser.id,
    req,
    trialSession.id,
    trialSession.absolute_expires_at
  );

  // ═══ 2.6 context للـ trial ═══
  let trialContext = {
    plan: 'trial',
    subscription_status: 'active',
    subscription_expires_at: trial.trial_ends_at,
    context_type: 'tenant',
    hq_tenant_id: null,
    organization: null,
    tenant: null,
    pharmacy_enabled: false,
  };

  if (trial.tenant_id) {
    const { rows: tRows } = await pool.query(
      `SELECT id, name, is_active FROM tenants WHERE id = $1`,
      [trial.tenant_id]
    );
    if (tRows.length > 0) {
      trialContext.tenant = {
        id: tRows[0].id,
        name: tRows[0].name,
        is_active: tRows[0].is_active,
      };
    }
  }

  const trialAccess = await resolvePharmacyAccess({
    sub: trial.id,
    role: 'trial_store_admin',
    tenant_id: trial.tenant_id || null,
    organization_id: null,
  });
  trialContext.pharmacy_enabled = trialAccess.allowed === true;
  const trialUserObject = buildUserObject(trialUser);
  trialUserObject.pharmacy_enabled = trialAccess.allowed === true;

  // ═══ 2.7 رد بدون 2FA (trial لا يدعم 2FA) ═══
  return res.json({
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    expires_at: new Date(
      Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000
    ).toISOString(),
    refresh_token: trialRefresh.token,
    ...buildSessionMetadata(trialSession, 'trial_store_admin'),
    user: trialUserObject,
    context: trialContext,
    is_trial: true,
    trial: {
      starts_at: trial.trial_started_at || null,
      ends_at: trial.trial_ends_at,
    },
  });
}

    // ═══════════════════════════════════════════════════════
    // 3. لم يُعثر على المستخدم — نفس التكلفة والاستجابة
    // ═══════════════════════════════════════════════════════
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    return rejectInvalidLogin(normalizedEmail, res);

  } catch (err) {
    console.error('Auth /token error:', err.message);
    res.status(500).json({
      error: 'server_error',
      error_description: 'internal_error',
    });
  }
});

// ═══════════════════════════════════════════════════════════
//  GET /auth/v1/session
//  جلب الجلسة الكاملة من access_token (للدخول المباشر)
// ═══════════════════════════════════════════════════════════
router.get('/session', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'invalid_token' });
  const payload = req.user;

  try {
    // trial_signups أولًا: وجود صف trial يمنع الدخول عبر users وإن انتهت التجربة.
    const { rows: trialAccountRows } = await pool.query(
      `SELECT id FROM trial_signups WHERE id = $1 LIMIT 1`,
      [payload.sub]
    );
    const hasTrialAccount = trialAccountRows.length > 0;

    // ─── 1. users ───
    const { rows: userRows } = await pool.query(
      `SELECT id, email, full_name, role, tenant_id, organization_id,
 is_active, invite_status
 FROM users WHERE id = $1`,
      [payload.sub]
    );

    if (userRows.length > 0 && !hasTrialAccount) {
      const user = userRows[0];
      if (user.is_active === false) {
        return res.status(403).json({ error: 'account_disabled' });
      }

      const context = await buildUserContext(user);
      const userObject = buildUserObject(user);
      userObject.pharmacy_enabled = context.pharmacy_enabled === true;
      return res.json({
        user: userObject,
        context,
        session: await sessionMetaForRequest(req, user.role),
      });
    }

    // ─── 2. trial_signups ───
    const { rows: trialRows } = await pool.query(
      `SELECT id, email, full_name, tenant_id, trial_ends_at
 FROM trial_signups WHERE id = $1`,
      [payload.sub]
    );

    if (trialRows.length > 0) {
      const trial = trialRows[0];

      if (new Date() >= new Date(trial.trial_ends_at)) {
        return res.status(403).json({ error: 'trial_expired' });
      }

      const trialUser = {
        id: trial.id,
        email: trial.email,
        full_name: trial.full_name,
        role: 'trial_store_admin',
        tenant_id: trial.tenant_id,
        organization_id: null,
        is_active: true,
        invite_status: 'accepted',
      };

      let trialContext = {
        plan: 'trial',
        subscription_status: 'active',
        subscription_expires_at: trial.trial_ends_at,
        context_type: 'tenant',
        hq_tenant_id: null,
        organization: null,
        tenant: null,
        pharmacy_enabled: false,
      };

      if (trial.tenant_id) {
        const { rows: tRows } = await pool.query(
          `SELECT id, name, is_active FROM tenants WHERE id = $1`,
          [trial.tenant_id]
        );
        if (tRows.length > 0) {
          trialContext.tenant = {
            id: tRows[0].id,
            name: tRows[0].name,
            is_active: tRows[0].is_active,
          };
        }
      }

      const trialAccess = await resolvePharmacyAccess({
        sub: trial.id,
        role: 'trial_store_admin',
        tenant_id: trial.tenant_id || null,
        organization_id: null,
      });
      trialContext.pharmacy_enabled = trialAccess.allowed === true;
      const trialUserObject = buildUserObject(trialUser);
      trialUserObject.pharmacy_enabled = trialAccess.allowed === true;

      return res.json({
        user: trialUserObject,
        context: trialContext,
        session: await sessionMetaForRequest(req, 'trial_store_admin'),
      });
    }

    return res.status(404).json({ error: 'user_not_found' });
  } catch (err) {
    return res.status(401).json({
      error: 'invalid_token',
      error_description: err.message,
    });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/session/touch — إثبات نشاط المستخدم
// ═══════════════════════════════════════════════════════════
router.post('/session/touch', apiLimiter, async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'invalid_token' });
  }
  return res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════
//  GET /auth/v1/user — للتوافق مع الكود القديم
// ═══════════════════════════════════════════════════════════
router.get('/user', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'invalid_token' });
  const payload = req.user;

  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name, u.phone, u.role,
 u.tenant_id, u.organization_id, u.is_active, u.invite_status, u.created_at,
 t.name AS tenant_name
 FROM users u
 LEFT JOIN tenants t ON t.id = u.tenant_id
 WHERE u.id = $1`,
      [payload.sub]
    );
    const { rows: trialRows } = await pool.query(
      `SELECT id, trial_ends_at FROM trial_signups WHERE id = $1 LIMIT 1`,
      [payload.sub]
    );
    if (!rows.length) return res.status(404).json({ error: 'user_not_found' });
    if (trialRows.length > 0 && new Date() >= new Date(trialRows[0].trial_ends_at)) {
      return res.status(403).json({ error: 'trial_expired' });
    }
    const userObject = buildUserObject(rows[0]);
    const access = await resolvePharmacyAccess({
      sub: rows[0].id,
      role: rows[0].role,
      tenant_id: rows[0].tenant_id || null,
      organization_id: rows[0].organization_id || null,
    });
    userObject.pharmacy_enabled = access.allowed === true;
    userObject.session = await sessionMetaForRequest(req, rows[0].role);
    res.json(userObject);
  } catch (err) {
    res.status(401).json({ error: 'invalid_token', error_description: err.message });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/token/refresh
// ═══════════════════════════════════════════════════════════
router.post('/token/refresh', refreshLimiter, async (req, res) => {
  try {
    const { refresh_token } = req.body || {};
    if (!refresh_token) {
      return res.status(400).json({
        error: 'invalid_request',
        error_description: 'refresh_token is required',
      });
    }

    const { rows } = await pool.query(
      `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at, rt.session_id,
              s.started_at, s.last_seen_at, s.absolute_expires_at,
              s.revoked_at AS session_revoked_at,
              u.id AS uid, u.email, u.full_name, u.role,
              u.tenant_id, u.organization_id, u.is_active,
              u.invite_status, u.phone
         FROM refresh_tokens rt
         JOIN users u ON u.id = rt.user_id
         LEFT JOIN user_sessions s ON s.id = rt.session_id
        WHERE rt.token = $1`,
      [refresh_token]
    );

    if (!rows.length) {
      return res.status(401).json({
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      });
    }

    const record = rows[0];

    // Reuse of a rotated refresh token revokes the entire session.
    if (record.revoked_at) {
      if (record.session_id) {
        await pool.query(
          `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW())
            WHERE session_id = $1 AND revoked_at IS NULL`,
          [record.session_id]
        );
        await pool.query(
          `UPDATE user_sessions
              SET revoked_at = COALESCE(revoked_at, NOW()),
                  revoke_reason = COALESCE(revoke_reason, 'refresh_reuse'),
                  updated_at = NOW()
            WHERE id = $1`,
          [record.session_id]
        );
        invalidateSessionCache(record.session_id);
      }
      return res.status(401).json({
        error: 'invalid_grant',
        error_description: 'Refresh token revoked',
      });
    }

    if (new Date(record.expires_at) < new Date()) {
      return res.status(401).json({
        error: 'invalid_grant',
        error_description: 'Refresh token expired',
      });
    }
    if (record.is_active === false) {
      return res.status(403).json({
        error: 'account_disabled',
        error_description: 'Account is disabled',
      });
    }

    // حسابات التجربة تُتحقق من trial_signups أولًا (المصدر الوحيد للصلاحية).
    const trialRes = await pool.query(
      `SELECT id, trial_ends_at FROM trial_signups
        WHERE id = $1 OR email = $2 LIMIT 1`,
      [record.uid, record.email]
    );
    if (record.role === 'trial_store_admin' && !trialRes.rows.length) {
      return res.status(401).json({
        error: 'invalid_grant',
        error_description: 'Trial account not found',
      });
    }
    if (
      trialRes.rows.length &&
      new Date() >= new Date(trialRes.rows[0].trial_ends_at)
    ) {
      return res.status(403).json({
        error: 'trial_expired',
        error_description: 'انتهت فترة التجربة. يرجى الترقية للاستمرار.',
      });
    }

    const user = {
      id: record.uid,
      email: record.email,
      full_name: record.full_name,
      phone: record.phone || null,
      role: record.role,
      tenant_id: record.tenant_id,
      organization_id: record.organization_id,
      is_active: record.is_active,
      invite_status: record.invite_status,
    };

    let session = null;
    if (record.session_id) {
      if (record.session_revoked_at) {
        return res.status(401).json({
          error: 'invalid_grant',
          error_description: 'Session revoked',
        });
      }
      session = {
        id: record.session_id,
        started_at: record.started_at,
        last_seen_at: record.last_seen_at,
        absolute_expires_at: record.absolute_expires_at,
        revoked_at: record.session_revoked_at,
        user_id: record.user_id,
      };
      const now = Date.now();
      const clientActivityMs = Date.parse(req.body?.last_activity_at || '');
      if (
        Number.isFinite(clientActivityMs) &&
        clientActivityMs <= now + 60 * 1000
      ) {
        session.last_seen_at = new Date(
          Math.max(
            new Date(session.last_seen_at).getTime(),
            clientActivityMs
          )
        );
      }
      if (
        isSessionAbsoluteExpired(session, now) ||
        isSessionIdleExpired(session, record.role, now)
      ) {
        await pool.query(
          `UPDATE user_sessions
              SET revoked_at = COALESCE(revoked_at, NOW()),
                  revoke_reason = COALESCE(revoke_reason, 'expired'),
                  updated_at = NOW()
            WHERE id = $1`,
          [session.id]
        );
        invalidateSessionCache(session.id);
        return res.status(401).json({
          error: 'invalid_grant',
          error_description: 'Session expired',
        });
      }
    } else {
      // Legacy refresh token created before session tracking.
      session = await createSession(user, req);
      await pool.query(
        `UPDATE refresh_tokens SET session_id = $1 WHERE id = $2`,
        [session.id, record.id]
      );
    }

    // Rotation: revoke the old token and issue a replacement in the same session.
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1`,
      [record.id]
    );
    await pool.query(
      `UPDATE user_sessions
          SET last_seen_at = NOW(), updated_at = NOW()
        WHERE id = $1`,
      [session.id]
    );
    session.last_seen_at = new Date();

    const response = await buildAuthResponse(user, req, { session });
    res.json(response);
  } catch (err) {
    console.error('Refresh error:', err.message);
    res.status(500).json({
      error: 'server_error',
      error_description: 'internal_error',
    });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/recover
// ═══════════════════════════════════════════════════════════
router.post('/recover', validate(recoverSchema), async (req, res) => {
  try {
    const { email } = req.body || {};
    const normalizedEmail = email.toLowerCase().trim();

    const { rows: trialRows } = await pool.query(
      `SELECT id, email FROM trial_signups WHERE email = $1 LIMIT 1`,
      [normalizedEmail]
    );
    let rows = trialRows;
    if (rows.length === 0) {
      const userRows = await pool.query(
        `SELECT id, email FROM users WHERE email = $1`,
        [normalizedEmail]
      );
      rows = userRows.rows;
    }

    if (rows.length > 0) {
      const user = rows[0];
      // مولّد آمن تشفيريًا + تخزين الهاش فقط
      const code = String(crypto.randomInt(100000, 1000000));
      const codeHash = crypto.createHash('sha256').update(code).digest('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await pool.query(
        `UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
        [user.id]
      );

      await pool.query(
        `INSERT INTO password_resets (user_id, email, code, expires_at)
 VALUES ($1, $2, $3, $4)`,
        [user.id, user.email, codeHash, expiresAt]
      );

      // إرسال الكود بالبريد — لا يُطبع في السجلات أبدًا
      try {
        await sendEmail({
          to: user.email,
          subject: 'إعادة تعيين كلمة المرور — Stokzi',
          text: `رمز إعادة تعيين كلمة المرور:${code}\nالرمز صالح لمدة 15 دقيقة ولا يجب مشاركته مع أي شخص.`,
          html: `<div dir="rtl" style="font-family:sans-serif">
 <img src="${(process.env.FRONTEND_URL || 'https://stokzi.com').replace(/\/$/, '')}/logo512.png" alt="Stokzi" width="64" height="64" style="display:block;margin:0 0 12px;border-radius:16px;" />
 <h2 style="margin:0 0 4px">Stokzi</h2>
 <p style="margin:0 0 18px;color:#64748b">من الرف إلى التقرير</p>
 <p>طلب إعادة تعيين كلمة المرور لحسابك في <b>Stokzi</b>.</p>
 <p>رمز التحقق:</p>
 <p style="font-size:26px;letter-spacing:6px;font-weight:bold">${code}</p>
 <p>الرمز صالح لمدة 15 دقيقة. إن لم تطلب ذلك فتجاهل هذه الرسالة.</p>
 </div>`,
        });
      } catch (mailErr) {
        console.error('Reset email failed:', mailErr.message);
      }
    }

    res.json({ message: 'If the email is registered, a reset code has been sent.' });
  } catch (err) {
    console.error('Recover error:', err.message);
    res.status(500).json({ error: 'server_error', error_description: 'internal_error' });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/verify
// ═══════════════════════════════════════════════════════════
router.post('/verify', validate(verifySchema), async (req, res) => {
  try {
    const { email, code } = req.body || {};
    const normalizedCode = String(code).trim();
    const codeHash = crypto.createHash('sha256').update(normalizedCode).digest('hex');

    const { rows } = await pool.query(
      `SELECT pr.id, pr.user_id, pr.code, pr.expires_at, pr.used_at, u.email
 FROM password_resets pr
 JOIN users u ON u.id = pr.user_id
 WHERE pr.email = $1 AND pr.code = $2
 ORDER BY pr.created_at DESC LIMIT 1`,
      [email.toLowerCase().trim(), codeHash]
    );

    if (!rows.length) {
      return res.status(400).json({ error: 'invalid_code', error_description: 'Invalid code' });
    }

    const reset = rows[0];
    if (reset.used_at) {
      return res.status(400).json({ error: 'code_used', error_description: 'Code already used' });
    }
    if (new Date(reset.expires_at) < new Date()) {
      return res.status(400).json({ error: 'code_expired', error_description: 'Code expired' });
    }

    await pool.query(`UPDATE password_resets SET used_at = NOW() WHERE id = $1`, [reset.id]);

    const tempToken = jwt.sign(
      { sub: reset.user_id, email: reset.email, purpose: 'password_reset' },
      JWT_SECRET,
      { expiresIn: '15m' }
    );

    res.json({ access_token: tempToken, token_type: 'bearer', message: 'Code verified.' });
  } catch (err) {
    console.error('Verify error:', err.message);
    res.status(500).json({ error: 'server_error', error_description: 'internal_error' });
  }
});

// ═══════════════════════════════════════════════════════════
//  PUT /auth/v1/user
// ═══════════════════════════════════════════════════════════
router.put('/user', validate(updatePasswordSchema), async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.replace('Bearer ', '').trim();
    if (!token) return res.status(401).json({ error: 'missing_token' });

    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch (err) {
      return res.status(401).json({ error: 'invalid_token', error_description: err.message });
    }

    if (payload.purpose !== 'password_reset') {
      return res.status(403).json({ error: 'invalid_purpose', error_description: 'Token not for password reset' });
    }

    const { password } = req.body || {};
    const passwordHash = await bcrypt.hash(password, 10);

    const updateResult = await pool.query(
      `WITH updated_user AS (
 UPDATE users
 SET password_hash = $1, updated_at = NOW()
 WHERE id = $2
 RETURNING id, email, role
 ),
 updated_trial AS (
 UPDATE trial_signups t
 SET password_hash = $1, updated_at = NOW()
 FROM updated_user u
 WHERE t.id = u.id
 RETURNING t.id
 )
 SELECT id, email, role FROM updated_user`,
      [passwordHash, payload.sub]
    );

    if (updateResult.rows.length === 0) {
      return res.status(404).json({ error: 'user_not_found' });
    }

    await pool.query(
      `UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
      [payload.sub]
    );
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
      [payload.sub]
    );
    await pool.query(
      `UPDATE user_sessions
          SET revoked_at = COALESCE(revoked_at, NOW()),
              revoke_reason = COALESCE(revoke_reason, 'password_reset'),
              updated_at = NOW()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [payload.sub]
    );
    invalidateUserSessionsCache(payload.sub);

    res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    console.error('PUT /user error:', err.message);
    res.status(500).json({ error: 'server_error', error_description: 'internal_error' });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/2fa/verify-login — التحقق من 2FA أثناء Login
// يستخدم TOTP الحقيقي + context كامل
// ═══════════════════════════════════════════════════════════
router.post('/2fa/verify-login', async (req, res) => {
  try {
    const { temp_token, code } = req.body || {};

    if (!temp_token || !code) {
      return res.status(400).json({
        error: 'invalid_request',
        error_description: 'temp_token and code required',
      });
    }

    // فك temp_token
    let payload;
    try {
      payload = jwt.verify(temp_token, JWT_SECRET);
    } catch (err) {
      return res.status(401).json({
        error: 'invalid_token',
        error_description: 'Invalid or expired temp token',
      });
    }

    if (payload.purpose !== '2fa_pending') {
      return res.status(403).json({
        error: 'invalid_purpose',
        error_description: 'Token not for 2FA',
      });
    }

    // جلب user + secret
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name, u.role, u.tenant_id, u.organization_id,
 u.is_active, u.invite_status,
 tfa.secret, tfa.enabled
 FROM users u
 JOIN two_factor_auth tfa ON tfa.user_id = u.id
 WHERE u.id = $1`,
      [payload.sub]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'user_not_found' });
    }

    const user = rows[0];

    if (!user.enabled) {
      return res.status(400).json({
        error: 'invalid_request',
        error_description: '2FA not enabled',
      });
    }

    if (user.is_active === false) {
      return res.status(403).json({
        error: 'account_disabled',
        error_description: 'Account is disabled',
      });
    }

    // ═══ التحقق بـ TOTP ═══
    const { authenticator } = require('otplib');
    authenticator.options = { window: 1, step: 30, digits: 6 };

    const isValid = authenticator.verify({
      token: String(code).trim(),
      secret: user.secret,
    });

    if (!isValid) {
      return res.status(400).json({
        error: 'invalid_code',
        error_description: 'Invalid 2FA code',
      });
    }

    // ═══ تحديث last_login + invite_status ═══
    await pool.query(
      `UPDATE users
 SET last_login = NOW(),
 invite_status = CASE
 WHEN invite_status = 'pending' THEN 'accepted'
 ELSE invite_status
 END,
 updated_at = NOW()
 WHERE id = $1`,
      [user.id]
    );

    // ═══ بناء auth response كامل ═══
    const response = await buildAuthResponse(user, req);
    res.json(response);
  } catch (err) {
    console.error('2FA verify-login error:', err.message);
    res.status(500).json({
      error: 'server_error',
      error_description: 'internal_error',
    });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/logout — تسجيل خروج (إبطال refresh tokens)
// ═══════════════════════════════════════════════════════════
router.post('/logout', apiLimiter, async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.replace('Bearer ', '').trim();
    if (!token) return res.json({ ok: true });

    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (payload.sid) {
        await pool.query(
          `UPDATE refresh_tokens
              SET revoked_at = NOW()
            WHERE session_id = $1 AND revoked_at IS NULL`,
          [payload.sid]
        );
        await pool.query(
          `UPDATE user_sessions
              SET revoked_at = COALESCE(revoked_at, NOW()),
                  revoke_reason = COALESCE(revoke_reason, 'logout'),
                  updated_at = NOW()
            WHERE id = $1 AND user_id = $2`,
          [payload.sid, payload.sub]
        );
        invalidateSessionCache(payload.sid);
      } else {
        // Legacy access tokens had no session id; preserve the old safe
        // behaviour and end all of that user's refresh sessions.
        await pool.query(
          `UPDATE refresh_tokens SET revoked_at = NOW()
 WHERE user_id = $1 AND revoked_at IS NULL`,
          [payload.sub]
        );
        await pool.query(
          `UPDATE user_sessions
              SET revoked_at = COALESCE(revoked_at, NOW()),
                  revoke_reason = COALESCE(revoke_reason, 'logout'),
                  updated_at = NOW()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [payload.sub]
        );
        invalidateUserSessionsCache(payload.sub);
      }
    } catch {
      // ignore invalid token
    }

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/signup — تسجيل عام (invite-based فقط)
// ═══════════════════════════════════════════════════════════
router.post('/signup', validate(signupSchema), async (req, res) => {
  try {
    const { email, password, full_name, invite_token } = req.body || {};
    const normalizedEmail = email.toLowerCase().trim();

    // ─── 1. يجب أن يكون معه invite صالح ───
    if (!invite_token) {
      return res.status(403).json({
        error: 'invite_required',
        error_description: 'Public signup requires an invitation. Please use trial signup.',
      });
    }

    // ─── 2. التحقق من الدعوة في users ───
    const { rows: invited } = await pool.query(
      `SELECT id, email, full_name, role, tenant_id, organization_id, invite_status
 FROM users
 WHERE email = $1 AND invite_status = 'pending'`,
      [normalizedEmail]
    );

    if (!invited.length) {
      return res.status(404).json({
        error: 'invite_not_found',
        error_description: 'No pending invitation found for this email.',
      });
    }

    const inv = invited[0];

    // ─── 3. تحديث كلمة المرور + قبول الدعوة ───
    const passwordHash = await bcrypt.hash(password, 10);

    const { rows: updated } = await pool.query(
      `UPDATE users
 SET password_hash = $1,
 full_name = COALESCE($2, full_name),
 invite_status = 'accepted',
 is_active = true,
 updated_at = NOW()
 WHERE id = $3
 RETURNING id, email, full_name, role, tenant_id, organization_id,
 is_active, invite_status`,
      [passwordHash, full_name || null, inv.id]
    );

    const user = updated[0];

    // ─── 4. تسجيل الدخول تلقائياً ───
    const response = await buildAuthResponse(user, req);
    res.status(201).json(response);

  } catch (err) {
    console.error('Signup error:', err.message);
    res.status(500).json({ error: 'server_error', error_description: 'internal_error' });
  }
});

// ═══════════════════════════════════════════════════════════
//  POST /auth/v1/trial-signup — تسجيل تجريبي 7 أيام
// كلمة مرور عشوائية Trial### — تُعرض مرة واحدة
// لا JWT — المستخدم يذهب لـ /login
// ═══════════════════════════════════════════════════════════
router.post('/trial-signup', async (req, res) => {
  const client = await pool.connect();
  try {
    const { email, full_name, phone, store_name } = req.body || {};
    const country = normalizeCountry(req.body?.country);

    // ═══ Validation ═══
    if (!email || !email.includes('@')) {
      return res.status(400).json({
        error: 'invalid_email',
        error_description: 'Invalid email',
      });
    }
    if (!full_name || !full_name.trim()) {
      return res.status(400).json({
        error: 'missing_name',
        error_description: 'Full name is required',
      });
    }
    if (!country) {
      return res.status(400).json({
        error: 'invalid_country',
        error_description: 'Country is required (EG, OM, or AE)',
      });
    }

    // ═══ فرض إعدادات المنصة (allowRegistration + maxStores) ═══
    const platform = await getPlatformSettings();

    if (!platform.allowRegistration) {
      return res.status(403).json({
        error: 'registration_disabled',
        error_description: 'التسجيل مغلق حاليًا. تواصل مع الدعم.',
      });
    }

    const maxStores = Number(platform.maxStores) || 100000;
    const { rows: countRows } = await client.query(
      'SELECT COUNT(*)::int AS total FROM tenants'
    );

    if (countRows[0].total >= maxStores) {
      return res.status(403).json({
        error: 'store_limit_reached',
        error_description:
          'تم الوصول إلى الحد الأقصى لعدد المحلات. تواصل مع الدعم.',
      });
    }
    // ═══ نهاية الفرض ═══

    const normalizedEmail = email.toLowerCase().trim();

    const trialPassword = generateTrialPassword();
    const passwordHash = await bcrypt.hash(trialPassword, 10);

    await client.query('BEGIN');

    // ═══ 1. فحص وجود بريد مسجّل ═══
    const { rows: existingUser } = await client.query(
      `SELECT id FROM users WHERE email = $1`,
      [normalizedEmail]
    );
    if (existingUser.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'email_taken',
        error_description: 'This email is already registered.',
      });
    }

    const { rows: existingTrial } = await client.query(
      `SELECT id FROM trial_signups WHERE email = $1`,
      [normalizedEmail]
    );
    if (existingTrial.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'trial_exists',
        error_description: 'This email already has a trial.',
      });
    }

    // ═══ 2. إنشاء tenant ═══
    const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const { rows: tenantRows } = await client.query(
      `INSERT INTO tenants
 (name, email, phone, is_active, subscription_plan, subscription_status,
 subscription_started_at, subscription_expires_at)
 VALUES ($1, $2, $3, true, 'trial', 'active', NOW(), $4)
 RETURNING id, name`,
      [
        store_name?.trim() || `محل${full_name.trim()}`,
        normalizedEmail,
        phone || null,
        trialEndsAt,
      ]
    );
    const tenant = tenantRows[0];

    // ═══ 2.1 حفظ بلد المحل وعملته ═══
    const countryMeta = await setTenantCountry(client, tenant.id, country);

    // ═══ 3. إنشاء trial_signups (مع password_hash) ═══
    const trialId = crypto.randomUUID();

    await client.query(
      `INSERT INTO trial_signups
 (id, email, full_name, phone, tenant_id, tenant_name,
 trial_started_at, trial_ends_at, role, is_active, password_hash)
 VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, 'trial_store_admin', true, $8)`,
      [
        trialId,
        normalizedEmail,
        full_name.trim(),
        phone || null,
        tenant.id,
        tenant.name,
        trialEndsAt,
        passwordHash,
      ]
    );

    // ═══ 3.1 صف users مرآة للعمليات (FK) — المصادقة تبقى من trial_signups ═══
    await client.query(
      `INSERT INTO users
 (id, email, full_name, phone, role, tenant_id,
 password_hash, is_active, invite_status)
 VALUES ($1, $2, $3, $4, 'trial_store_admin', $5, $6, true, 'accepted')`,
      [
        trialId,
        normalizedEmail,
        full_name.trim(),
        phone || null,
        tenant.id,
        passwordHash,
      ]
    );

    // ═══ 4. خزينة افتراضية — لا تُفشل التسجيل إن فشلت ═══
    await client.query('SAVEPOINT trial_treasury');
    try {
      await ensureDefaultTreasury(client, tenant.id);
      await client.query('RELEASE SAVEPOINT trial_treasury');
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT trial_treasury').catch(() => {});
      console.warn('trial treasury create failed (non-fatal):', err.code, err.message);
    }

    await client.query('COMMIT');

    // ═══ 4. الرد — بدون JWT (المستخدم يذهب لـ /login) ═══
    res.status(201).json({
      ok: true,
      success: true,
      user: {
        id: trialId,
        email: normalizedEmail,
        full_name: full_name.trim(),
        role: 'trial_store_admin',
        tenant_id: tenant.id,
        invite_status: 'accepted',
      },
      context: {
        plan: 'trial',
        subscription_status: 'active',
        subscription_expires_at: trialEndsAt,
        context_type: 'tenant',
        tenant: {
          id: tenant.id,
          name: tenant.name,
          country: countryMeta.code,
          currency: countryMeta.currency,
        },
      },
      trial: {
        starts_at: new Date().toISOString(),
        ends_at: trialEndsAt,
        days_total: 7,
      },
      temporary_password: trialPassword,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Trial signup error:', err.message);
    res.status(500).json({
      error: 'server_error',
      error_description: 'internal_error',
    });
  } finally {
    client.release();
  }
});

module.exports = router;