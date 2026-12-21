// ═══════════════════════════════════════════════
//  src/routes/trials.js
//  إدارة المستخدمين التجريبيين — 4 endpoints
// ═══════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const pool = require('../db-service');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const {
  getTrialDemoStatus,
  seedTrialDemoData,
  resetTrialDemoData,
} = require('../services/trialDemoData');

const router = express.Router();
router.use(auditMiddleware);

const ALLOWED_PLANS = ['standard', 'standard_plus'];

function requireRole(user, roles) {
  if (!user?.sub) return { ok: false, code: 401, error: 'Authentication required' };
  if (!roles.includes(user.role)) return { ok: false, code: 403, error: 'Access denied' };
  return { ok: true };
}

function requireTrialOwner(user) {
  if (!user?.sub) return { ok: false, code: 401, error: 'Authentication required' };
  if (user.role !== 'trial_store_admin') {
    return { ok: false, code: 403, error: 'Access denied' };
  }
  if (!user.tenant_id) return { ok: false, code: 400, error: 'tenant_required' };
  return { ok: true };
}

function sendDemoError(res, err, route) {
  if (err.statusCode && err.statusCode < 500) {
    return res.status(err.statusCode).json({
      ok: false,
      error: err.code || 'trial_demo_error',
      message: err.message,
    });
  }

  console.error(`${route} error:`, err);
  return res.status(500).json({
    ok: false,
    error: 'internal_server_error',
    ...(String(process.env.ALLOW_ERROR_DETAILS || '').toLowerCase() === 'true'
      ? { message: err.message }
      : {}),
  });
}

// ═══════════════════════════════════════════════
//  POST /api/trials/convert
//  تحويل trial → عميل دائم
// ═══════════════════════════════════════════════
router.post('/convert', optionalAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const check = requireRole(req.user, ['developer', 'org_admin', 'dev_assistant']);
    if (!check.ok) {
      return res.status(check.code).json({ ok: false, error: check.error });
    }

    const { email, subscriptionPlan = 'standard' } = req.body;

    if (!email) {
      return res.status(400).json({ ok: false, error: 'email is required' });
    }
    if (!ALLOWED_PLANS.includes(subscriptionPlan)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid plan. Allowed: ${ALLOWED_PLANS.join(', ')}`,
      });
    }

    await client.query('BEGIN');

    // ─── 1. جلب trial_signup ───
    const trialRes = await client.query(
      `SELECT * FROM trial_signups WHERE email = $1 LIMIT 1`,
      [email.toLowerCase().trim()]
    );

    if (trialRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        ok: false,
        error: 'لم يتم العثور على المستخدم التجريبي',
      });
    }

    const trialUser = trialRes.rows[0];

    // ─── 2. ابحث عن صف المرآة (id أولًا ثم email) ───
    let existingRes = await client.query(
      `SELECT id, role FROM users WHERE id = $1 LIMIT 1`,
      [trialUser.id]
    );
    if (existingRes.rows.length === 0) {
      existingRes = await client.query(
        `SELECT id, role FROM users WHERE email = $1 LIMIT 1`,
        [trialUser.email]
      );
    }

    let userId;

    if (existingRes.rows.length > 0) {
      // صف المرآة موجود — رقّه إلى store_admin واحتفظ ببياناته وكلمة مروره.
      userId = existingRes.rows[0].id;
      await client.query(
        `UPDATE users
            SET role = 'store_admin',
                is_active = true,
                invite_status = 'accepted',
                full_name = COALESCE(full_name, $2),
                phone = COALESCE(phone, $3),
                tenant_id = COALESCE(tenant_id, $4),
                updated_at = NOW()
          WHERE id = $1`,
        [
          userId,
          trialUser.full_name || null,
          trialUser.phone || null,
          trialUser.tenant_id || null,
        ]
      );

      // كلمة مرور التجربة هي المصدر قبل الترقية؛ زامِنها مع الصف المرآة.
      if (
        existingRes.rows[0].role === 'trial_store_admin' &&
        trialUser.password_hash
      ) {
        await client.query(
          `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
          [trialUser.password_hash, userId]
        );
      }
    } else {
      // ─── 3. إنشاء مستخدم جديد ───
      userId = trialUser.id || crypto.randomUUID();
      const passwordHash =
        trialUser.password_hash || (await bcrypt.hash('Trial123!', 10));

      await client.query(
        `INSERT INTO users
          (id, email, full_name, phone, role, password_hash, tenant_id,
           is_active, invite_status)
         VALUES ($1, $2, $3, $4, 'store_admin', $5, $6, true, 'accepted')`,
        [
          userId,
          trialUser.email,
          trialUser.full_name || null,
          trialUser.phone || null,
          passwordHash,
          trialUser.tenant_id || null,
        ]
      );
    }

    // ─── 4. تحديث المحل بالخطة ───
    if (trialUser.tenant_id) {
      const now = new Date();
      const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

      await client.query(
        `UPDATE tenants
         SET subscription_plan = $1,
             subscription_status = 'active',
             subscription_started_at = $2,
             subscription_expires_at = $3,
             updated_at = NOW()
         WHERE id = $4`,
        [subscriptionPlan, now, expiresAt, trialUser.tenant_id]
      );
    }

    // ─── 5. حذف من trial_signups ───
    await client.query(`DELETE FROM trial_signups WHERE id = $1`, [
      trialUser.id,
    ]);

    await client.query('COMMIT');

    await req.audit({
      action: 'convert-trial',
      tableName: 'trial_signups',
      recordId: userId,
      newData: { email: trialUser.email, plan: subscriptionPlan },
    });

    res.json({
      ok: true,
      success: true,
      message: '✅ تم تحويل المستخدم التجريبي إلى عميل دائم',
      userId,
      email: trialUser.email,
      tenantId: trialUser.tenant_id,
      plan: subscriptionPlan,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/trials/convert error:', err.message);
    res.status(500).json({ ok: false, success: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/trials/extend
//  تمديد فترة التجربة
// ═══════════════════════════════════════════════
router.post('/extend', optionalAuth, async (req, res) => {
  try {
    const check = requireRole(req.user, ['developer', 'org_admin', 'dev_assistant']);
    if (!check.ok) return res.status(check.code).json({ ok: false, error: check.error });

    const { email, days = 7 } = req.body;

    if (!email) {
      return res.status(400).json({ ok: false, error: 'email is required' });
    }
    const numDays = Math.max(1, Math.min(parseInt(days) || 7, 365));

    // حساب النهاية الجديدة — نستخدم GREATEST مع القيمة الحالية
    const newEnd = new Date();
    newEnd.setDate(newEnd.getDate() + numDays);

    const result = await pool.query(
      `UPDATE trial_signups
       SET trial_ends_at = GREATEST(
         COALESCE(trial_ends_at, NOW()),
         $1::timestamptz
       )
       WHERE email = $2
       RETURNING id, email, trial_ends_at`,
      [newEnd, email.toLowerCase().trim()]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Trial user not found' });
    }

    await req.audit({
      action: 'extend-trial',
      tableName: 'trial_signups',
      recordId: result.rows[0].id,
      newData: { email, days: numDays, newEnd },
    });

    res.json({
      ok: true,
      success: true,
      message: `✅ تم تمديد التجربة بمقدار ${numDays} يوم`,
      trial_ends_at: result.rows[0].trial_ends_at,
    });
  } catch (err) {
    console.error('POST /api/trials/extend error:', err.message);
    res.status(500).json({ ok: false, success: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/trials — قائمة المستخدمين التجريبيين
// ═══════════════════════════════════════════════
router.get('/', optionalAuth, async (req, res) => {
  try {
    const check = requireRole(req.user, ['developer', 'org_admin', 'dev_assistant']);
    if (!check.ok) return res.status(check.code).json({ ok: false, error: check.error });

    const { status } = req.query;

    let where = 'WHERE 1=1';
    const params = [];

    if (status) {
      params.push(status);
      where += ` AND status = $${params.length}`;
    }

    const result = await pool.query(
      `SELECT * FROM trial_signups ${where} ORDER BY created_at DESC LIMIT 200`,
      params
    );

    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /api/trials error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/trials/demo-status
//  هل تم زرع بيانات التجربة؟ (للمستخدم التجريبي نفسه فقط)
// ═══════════════════════════════════════════════
router.get('/demo-status', optionalAuth, async (req, res) => {
  try {
    const check = requireTrialOwner(req.user);
    if (!check.ok) return res.status(check.code).json({ ok: false, error: check.error });

    const status = await getTrialDemoStatus(pool, req.user.tenant_id);
    res.json({ ok: true, ...status });
  } catch (err) {
    sendDemoError(res, err, 'GET /api/trials/demo-status');
  }
});

// ═══════════════════════════════════════════════
//  POST /api/trials/demo/seed
//  بدء التجربة: زرع البيانات من الصفر
// ═══════════════════════════════════════════════
router.post('/demo/seed', optionalAuth, async (req, res) => {
  const check = requireTrialOwner(req.user);
  if (!check.ok) return res.status(check.code).json({ ok: false, error: check.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await seedTrialDemoData(client, {
      tenantId: req.user.tenant_id,
      organizationId: req.user.organization_id || null,
    });
    await client.query('COMMIT');
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    sendDemoError(res, err, 'POST /api/trials/demo/seed');
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/trials/demo/reset
//  إعادة التعيين: مسح البيانات التجارية وزرعها من جديد
// ═══════════════════════════════════════════════
router.post('/demo/reset', optionalAuth, async (req, res) => {
  const check = requireTrialOwner(req.user);
  if (!check.ok) return res.status(check.code).json({ ok: false, error: check.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await resetTrialDemoData(client, {
      tenantId: req.user.tenant_id,
      organizationId: req.user.organization_id || null,
    });
    await client.query('COMMIT');
    res.json({ ok: true, ...result });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    sendDemoError(res, err, 'POST /api/trials/demo/reset');
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/trials/:email
//  حذف المستخدم التجريبي فقط — لتنظيف البقايا التي فقدت
//  محلّها (مثل سجلات قديمة كان tenant_id فيها فارغًا).
// ═══════════════════════════════════════════════
router.delete('/:email', optionalAuth, async (req, res) => {
  try {
    const check = requireRole(req.user, [
      'developer',
      'org_admin',
      'dev_assistant',
    ]);
    if (!check.ok) {
      return res.status(check.code).json({ ok: false, error: check.error });
    }

    const email = String(req.params.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ ok: false, error: 'email is required' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const trials = await client.query(
        `SELECT id FROM trial_signups WHERE lower(trim(email)) = $1`,
        [email]
      );
      if (!trials.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ ok: false, error: 'Trial not found' });
      }

      const trialIds = trials.rows.map((r) => r.id);
      const usersRes = await client.query(
        `SELECT id FROM users
          WHERE role <> 'developer'
            AND (
              id = ANY($1::uuid[])
              OR (
                role = 'trial_store_admin'
                AND lower(trim(email)) = $2
              )
            )`,
        [trialIds, email]
      );
      const userIds = usersRes.rows.map((r) => r.id);

      await client.query(
        `DELETE FROM trial_signups
          WHERE lower(trim(email)) = $1
             OR id = ANY($2::uuid[])`,
        [email, trialIds]
      );

      if (userIds.length > 0) {
        await client.query(
          `DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`,
          [userIds]
        );
        await client.query(
          `DELETE FROM password_resets WHERE user_id = ANY($1::uuid[])`,
          [userIds]
        );
        await client.query(
          `DELETE FROM users WHERE id = ANY($1::uuid[])`,
          [userIds]
        );
      }

      await client.query('COMMIT');
      res.json({ ok: true, deletedUsers: userIds.length });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('DELETE /api/trials/:email error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/trials/:email
//  جلب مستخدم تجريبي واحد
// ═══════════════════════════════════════════════
router.get('/:email', optionalAuth, async (req, res) => {
  try {
    const check = requireRole(req.user, ['developer', 'org_admin', 'dev_assistant']);
    if (!check.ok) return res.status(check.code).json({ ok: false, error: check.error });

    const result = await pool.query(
      `SELECT * FROM trial_signups
        WHERE lower(trim(email)) = lower(trim($1))
        ORDER BY created_at DESC
        LIMIT 1`,
      [req.params.email]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Trial not found' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /api/trials/:email error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;