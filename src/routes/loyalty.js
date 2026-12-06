// ═══════════════════════════════════════════════════════════════
//  src/routes/loyalty.js
//  ⭐ نقاط الولاء — عمليات ذرّية (Atomic) بـ FOR UPDATE
//
//  POST /api/loyalty/earn        كسب نقاط (فاتورة أو يدوي)
//  POST /api/loyalty/redeem      استبدال نقاط
//  GET  /api/loyalty/points/:id  رصيد عميل + مستواه
//  GET  /api/loyalty/transactions/:id  سجل حركات عميل (مُصفَّح)
//
//  ✅ معاملة واحدة (BEGIN/COMMIT) + قفل الصف ⇒ لا Lost Updates
//  ✅ منع الرصيد السالب
//  ✅ Idempotency: نفس invoice_id لا يُحتسب مرتين
//  ✅ تحديث المستوى (bronze/silver/gold/platinum) بعد كل حركة
//  ✅ RLS + Audit
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');

const router = express.Router();
router.use(auditMiddleware);

// ═══════════════════════════════════════════════
//  ⚙️ إعدادات (يجب أن تطابق src/config/loyalty.js)
// ═══════════════════════════════════════════════
const CURRENCY_PER_POINT = 10;
const POINT_REDEEM_VALUE = 0.01;
const TIERS = [
  { key: 'bronze', min: 0 },
  { key: 'silver', min: 500 },
  { key: 'gold', min: 2000 },
  { key: 'platinum', min: 5000 },
];

const earnedPoints = (total) => {
  const amount = Number(total) || 0;
  return amount > 0 ? Math.floor(amount / CURRENCY_PER_POINT) : 0;
};

const computeTier = (totalEarned) => {
  const total = Number(totalEarned) || 0;
  let current = TIERS[0].key;
  for (const tier of TIERS) if (total >= tier.min) current = tier.key;
  return current;
};

// ═══════════════════════════════════════════════
//  🔐 تنفيذ استعلام داخل سياق RLS على نفس الاتصال
//  ⚠️ إن كان queryAsUser في مشروعك يقبل client كوسيط رابع،
//     استبدل runAs(user, ...) بـ queryAsUser(user, sql, params, client).
// ═══════════════════════════════════════════════
const runAs = async (client, user, sql, params = []) => {
  // 1. تفعيل RLS المتوافق مع باقي الملفات (app.user_id, app.tenant_id)
  await client.query("SELECT set_config('app.user_id', $1, true)", [user.sub]);
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [user.tenant_id]);
  
  if (user.organization_id) {
    await client.query("SELECT set_config('app.organization_id', $1, true)", [user.organization_id]);
  }
  
  // 2. إبقاء الـ claims (لأن بعض سياسات RLS في جداول الولاء قد تعتمد عليها)
  const claims = {
    sub: user.sub || null,
    role: user.role || null,
    tenant_id: user.tenant_id || null,
    organization_id: user.organization_id || null,
  };
  await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);

  // 3. تنفيذ الاستعلام
  return client.query(sql, params);
};

const requireAuth = (req, res) => {
  if (!req.user || !req.user.sub) {
    res.status(401).json({ ok: false, error: 'Authentication required' });
    return false;
  }
  if (!req.user.tenant_id) {
    res.status(400).json({ ok: false, error: 'tenant_id_required' });
    return false;
  }
  return true;
};

// ═══════════════════════════════════════════════════════════════
//  POST /api/loyalty/earn
//  body: { customer_id, amount?, points?, invoice_id?, invoice_number?, source? }
//  ⚠️ لا يمكن تمرير amount و points معًا — واحد منهما فقط.
// ═══════════════════════════════════════════════════════════════
router.post('/earn', optionalAuth, async (req, res) => {
  if (!requireAuth(req, res)) return;

  const user = req.user;
  const tenantId = user.tenant_id;

  const {
    customer_id: customerId,
    amount,
    points: explicitPoints,
    invoice_id: invoiceId = null,
    invoice_number: invoiceNumber = null,
    source = 'purchase',
    description = null,
  } = req.body || {};

  if (!customerId) {
    return res.status(400).json({ ok: false, error: 'customer_id_required' });
  }
  if (amount !== undefined && explicitPoints !== undefined) {
    return res.status(400).json({
      ok: false,
      error: 'ambiguous_input',
      message: 'مرّر amount أو points — لا الاثنين',
    });
  }

  const computed =
    explicitPoints !== undefined ? Number(explicitPoints) : earnedPoints(amount);

  if (!Number.isFinite(computed) || computed <= 0) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_points',
      message: 'عدد النقاط يجب أن يكون أكبر من صفر',
    });
  }
  if (computed > 100000) {
    return res.status(400).json({
      ok: false,
      error: 'points_too_large',
      message: 'عدد النقاط كبير بشكل غير منطقي',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 🔒 قفل صف النقاط (أو إنشاؤه)
    let row = (
      await runAs(
        client,
        user,
        `SELECT id, points, total_points_earned, tier
           FROM loyalty_points
          WHERE tenant_id = $1 AND customer_id = $2
          FOR UPDATE`,
        [tenantId, customerId]
      )
    ).rows[0];

    if (!row) {
      await runAs(
        client,
        user,
        `INSERT INTO loyalty_points
           (tenant_id, customer_id, points, total_points_earned, tier, last_updated)
         VALUES ($1, $2, 0, 0, 'bronze', NOW())
         ON CONFLICT (tenant_id, customer_id) DO NOTHING`,
        [tenantId, customerId]
      );

      row = (
        await runAs(
          client,
          user,
          `SELECT id, points, total_points_earned, tier
             FROM loyalty_points
            WHERE tenant_id = $1 AND customer_id = $2
            FOR UPDATE`,
          [tenantId, customerId]
        )
      ).rows[0];
    }

    if (!row) {
      await client.query('ROLLBACK');
      return res.status(500).json({ ok: false, error: 'points_row_error' });
    }

    // ♻️ Idempotency: نفس الفاتورة لا تُحتسب مرتين
    if (invoiceId) {
      const dup = await runAs(
        client,
        user,
        `SELECT id, points FROM loyalty_transactions
          WHERE tenant_id = $1 AND invoice_id = $2 AND type = 'earn'
          LIMIT 1`,
        [tenantId, invoiceId]
      );
      if (dup.rows.length > 0) {
        await client.query('COMMIT');
        return res.json({
          ok: true,
          idempotent: true,
          data: {
            points: Number(row.points),
            tier: row.tier || computeTier(row.total_points_earned),
            earned: 0,
            transaction_id: dup.rows[0].id,
          },
        });
      }
    }

    const nextPoints = Number(row.points) + computed;
    const nextEarned = Number(row.total_points_earned) + computed;
    const tier = computeTier(nextEarned);

    await runAs(
      client,
      user,
      `UPDATE loyalty_points
          SET points = $1, total_points_earned = $2, tier = $3, last_updated = NOW()
        WHERE id = $4`,
      [nextPoints, nextEarned, tier, row.id]
    );

    const tx = await runAs(
      client,
      user,
      `INSERT INTO loyalty_transactions
         (tenant_id, customer_id, type, points, source, invoice_id, description, created_at)
       VALUES ($1, $2, 'earn', $3, $4, $5, $6, NOW())
       RETURNING id, created_at`,
      [
        tenantId,
        customerId,
        computed,
        source,
        invoiceId,
        description || `${computed}${invoiceNumber ? ` ${invoiceNumber}` : ''}`,
      ]
    );

    await req.audit({
      action: 'update',
      tableName: 'loyalty_points',
      recordId: row.id,
      oldData: { points: Number(row.points), tier: row.tier },
      newData: { points: nextPoints, tier },
    });

    await client.query('COMMIT');

    res.json({
      ok: true,
      data: {
        points: nextPoints,
        total_points_earned: nextEarned,
        tier,
        earned: computed,
        transaction_id: tx.rows[0].id,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /loyalty/earn error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════
//  POST /api/loyalty/redeem
//  body: { customer_id, points, invoice_id?, description? }
// ═══════════════════════════════════════════════════════════════
router.post('/redeem', optionalAuth, async (req, res) => {
  if (!requireAuth(req, res)) return;

  const user = req.user;
  const tenantId = user.tenant_id;
  const { customer_id: customerId, points, invoice_id: invoiceId = null, description = null } =
    req.body || {};

  const amount = Number(points);
  if (!customerId) {
    return res.status(400).json({ ok: false, error: 'customer_id_required' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_points',
      message: 'عدد النقاط يجب أن يكون أكبر من صفر',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const row = (
      await runAs(
        client,
        user,
        `SELECT id, points, total_points_earned, tier
           FROM loyalty_points
          WHERE tenant_id = $1 AND customer_id = $2
          FOR UPDATE`,
        [tenantId, customerId]
      )
    ).rows[0];

    if (!row) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'no_points_record' });
    }

    const current = Number(row.points);
    if (amount > current) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'insufficient_points',
        available: current,
        message: `الرصيد المتاح ${current} نقطة فقط`,
      });
    }

    const nextPoints = current - amount;
    const nextEarned = Number(row.total_points_earned); // لا تنقص المكتسبة
    const tier = computeTier(nextEarned);
    const value = Math.round(amount * POINT_REDEEM_VALUE * 100) / 100;

    await runAs(
      client,
      user,
      `UPDATE loyalty_points
          SET points = $1, tier = $2, last_updated = NOW()
        WHERE id = $3`,
      [nextPoints, tier, row.id]
    );

    const tx = await runAs(
      client,
      user,
      `INSERT INTO loyalty_transactions
         (tenant_id, customer_id, type, points, source, invoice_id, description, created_at)
       VALUES ($1, $2, 'redeem', $3, 'pos', $4, $5, NOW())
       RETURNING id`,
      [
        tenantId,
        customerId,
        -amount,
        invoiceId,
        description || `استبدال ${amount} نقطة = ${value}`,
      ]
    );

    await req.audit({
      action: 'update',
      tableName: 'loyalty_points',
      recordId: row.id,
      oldData: { points: current },
      newData: { points: nextPoints, redeemed: amount },
    });

    await client.query('COMMIT');

    res.json({
      ok: true,
      data: {
        points: nextPoints,
        tier,
        redeemed: amount,
        value,
        transaction_id: tx.rows[0].id,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /loyalty/redeem error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════
//  GET /api/loyalty/points/:customerId
// ═══════════════════════════════════════════════════════════════
router.get('/points/:customerId', optionalAuth, async (req, res) => {
  if (!requireAuth(req, res)) return;

  const user = req.user;
  try {
    const { rows } = await runAs(
      pool,
      user,
      `SELECT customer_id, points, total_points_earned, tier, last_updated
         FROM loyalty_points
        WHERE tenant_id = $1 AND customer_id = $2`,
      [user.tenant_id, req.params.customerId]
    );

    const row = rows[0];
    if (!row) {
      return res.json({
        ok: true,
        data: {
          customer_id: req.params.customerId,
          points: 0,
          total_points_earned: 0,
          tier: 'bronze',
        },
      });
    }

    res.json({
      ok: true,
      data: { ...row, tier: row.tier || computeTier(row.total_points_earned) },
    });
  } catch (err) {
    console.error('GET /loyalty/points error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════════════════════
//  GET /api/loyalty/transactions/:customerId?limit=&offset=
// ═══════════════════════════════════════════════════════════════
router.get('/transactions/:customerId', optionalAuth, async (req, res) => {
  if (!requireAuth(req, res)) return;

  const user = req.user;
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  try {
    const { rows } = await runAs(
      pool,
      user,
      `SELECT id, type, points, source, invoice_id, description, created_at
         FROM loyalty_transactions
        WHERE tenant_id = $1 AND customer_id = $2
        ORDER BY created_at DESC
        LIMIT $3 OFFSET $4`,
      [user.tenant_id, req.params.customerId, limit, offset]
    );

    res.json({ ok: true, count: rows.length, limit, offset, data: rows });
  } catch (err) {
    console.error('GET /loyalty/transactions error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;