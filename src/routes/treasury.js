// ═══════════════════════════════════════════════════════════════════
//  src/routes/treasury.js
//  🏦 الخزينة — صناديق + سندات قبض/صرف (MVP)
//  ✅ Transaction ذرّي لكل سند + فحص الرصيد
//  ✅ ترقيم تلقائي RCV/PAY
//  ✅ عزل بالمنشأة (tenant_id)
//  ✅ صلاحية accounts الحالية (بدون كسر الأدوار)
// ═══════════════════════════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { requirePermission } = require('../middleware/permissions');
const { auditMiddleware } = require('../middleware/audit');

const router = express.Router();
router.use(auditMiddleware);
router.use(optionalAuth);

// 🔐 صلاحيات الخزينة المستقلة
const voucherPermission = (req, res, next) =>
  requirePermission(
    req.body?.type === 'payment' ? 'treasury_payment' : 'treasury_receipt'
  )(req, res, next);

const METHODS = new Set(['cash', 'card', 'transfer', 'cheque']);
const TYPES = new Set(['receipt', 'payment']);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const requireTenant = (req, res) => {
  if (!req.user?.sub) {
    res.status(401).json({ ok: false, error: 'AUTH_REQUIRED' });
    return false;
  }
  if (!req.user.tenant_id) {
    res.status(400).json({ ok: false, error: 'TENANT_REQUIRED' });
    return false;
  }
  return true;
};

const fail = (res, status, code) =>
  res.status(status).json({ ok: false, error: code });

async function nextVoucherNo(client, tenantId, type) {
  const prefix = type === 'receipt' ? 'RCV' : 'PAY';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { rows } = await client.query(
      `SELECT COALESCE(MAX(
         NULLIF(regexp_replace(voucher_no, '^[A-Z]+-', ''), '')::int
       ), 0) AS last
       FROM public.treasury_transactions
       WHERE tenant_id = $1 AND type = $2`,
      [tenantId, type]
    );
    const next = Number(rows[0]?.last || 0) + 1 + attempt;
    const candidate = `${prefix}-${String(next).padStart(5, '0')}`;
    const { rows: exists } = await client.query(
      `SELECT 1 FROM public.treasury_transactions
       WHERE tenant_id = $1 AND type = $2 AND voucher_no = $3`,
      [tenantId, type, candidate]
    );
    if (exists.length === 0) return candidate;
  }
  throw Object.assign(new Error('VOUCHER_NO_FAILED'), { statusCode: 409 });
}

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/accounts
// ═══════════════════════════════════════════════════════════════════
router.get('/accounts', requirePermission('treasury_view'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT id, name, type, opening_balance, current_balance,
              min_balance, is_active, notes, created_at
       FROM public.treasury_accounts
       WHERE tenant_id = $1
       ORDER BY is_active DESC, created_at ASC`,
      [req.user.tenant_id]
    );
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('❌ treasury/accounts GET:', err.message);
    res.status(500).json({ ok: false, error: 'ACCOUNTS_FETCH_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  POST /api/treasury/accounts
// ═══════════════════════════════════════════════════════════════════
router.post('/accounts', requirePermission('treasury_manage'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { name, type = 'cash', opening_balance = 0, min_balance = 0, notes } = req.body || {};
  if (!name || !String(name).trim()) return fail(res, 400, 'NAME_REQUIRED');
  if (!['cash', 'bank', 'wallet'].includes(type)) return fail(res, 400, 'INVALID_TYPE');

  try {
    const opening = num(opening_balance);
    const { rows } = await pool.query(
      `INSERT INTO public.treasury_accounts
         (tenant_id, name, type, opening_balance, current_balance,
          min_balance, notes, created_by)
       VALUES ($1,$2,$3,$4,$4,$5,$6,$7)
       RETURNING *`,
      [
        req.user.tenant_id,
        String(name).trim(),
        type,
        opening,
        num(min_balance),
        notes || null,
        req.user.sub,
      ]
    );
    res.status(201).json({ ok: true, data: rows[0] });
  } catch (err) {
    console.error('❌ treasury/accounts POST:', err.message);
    res.status(500).json({ ok: false, error: 'ACCOUNT_CREATE_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  PUT /api/treasury/accounts/:id
// ═══════════════════════════════════════════════════════════════════
router.put('/accounts/:id', requirePermission('treasury_manage'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { name, type, min_balance, is_active, notes } = req.body || {};
  try {
    const { rows } = await pool.query(
      `UPDATE public.treasury_accounts
       SET name = COALESCE($3, name),
           type = COALESCE($4, type),
           min_balance = COALESCE($5, min_balance),
           is_active = COALESCE($6, is_active),
           notes = COALESCE($7, notes)
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      [
        req.params.id,
        req.user.tenant_id,
        name ? String(name).trim() : null,
        ['cash', 'bank', 'wallet'].includes(type) ? type : null,
        min_balance === undefined ? null : num(min_balance),
        typeof is_active === 'boolean' ? is_active : null,
        notes === undefined ? null : notes,
      ]
    );
    if (!rows[0]) return fail(res, 404, 'ACCOUNT_NOT_FOUND');
    res.json({ ok: true, data: rows[0] });
  } catch (err) {
    console.error('❌ treasury/accounts PUT:', err.message);
    res.status(500).json({ ok: false, error: 'ACCOUNT_UPDATE_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/transactions?type=&from=&to=&limit=
// ═══════════════════════════════════════════════════════════════════
router.get('/transactions', requirePermission('treasury_view'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { type, from, to } = req.query;
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);

  try {
    const params = [req.user.tenant_id];
    const where = ['t.tenant_id = $1'];
    if (TYPES.has(type)) {
      params.push(type);
      where.push(`t.type = $${params.length}`);
    }
    if (from) {
      params.push(from);
      where.push(`t.txn_date >= $${params.length}::date`);
    }
    if (to) {
      params.push(to);
      where.push(`t.txn_date <= $${params.length}::date`);
    }
    params.push(limit);

    const { rows } = await pool.query(
      `SELECT t.*, a.name AS account_name
       FROM public.treasury_transactions t
       JOIN public.treasury_accounts a ON a.id = t.account_id
       WHERE ${where.join(' AND ')}
       ORDER BY t.txn_date DESC, t.created_at DESC
       LIMIT $${params.length}`,
      params
    );
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('❌ treasury/transactions GET:', err.message);
    res.status(500).json({ ok: false, error: 'TRANSACTIONS_FETCH_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  POST /api/treasury/transactions
//  body: { account_id, type, amount, method, party_type, party_id,
//          party_name, reference, description, txn_date }
// ═══════════════════════════════════════════════════════════════════
router.post('/transactions', voucherPermission, async (req, res) => {
  if (!requireTenant(req, res)) return;

  const {
    account_id,
    type,
    amount,
    method = 'cash',
    party_type = 'other',
    party_id = null,
    party_name = null,
    reference = null,
    description = null,
    txn_date = null,
  } = req.body || {};

  if (!account_id) return fail(res, 400, 'ACCOUNT_REQUIRED');
  if (!TYPES.has(type)) return fail(res, 400, 'INVALID_TYPE');
  if (!METHODS.has(method)) return fail(res, 400, 'INVALID_METHOD');
  if (num(amount) <= 0) return fail(res, 400, 'INVALID_AMOUNT');
  if (!['customer', 'supplier', 'employee', 'other'].includes(party_type)) {
    return fail(res, 400, 'INVALID_PARTY_TYPE');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: accRows } = await client.query(
      `SELECT id, name, current_balance
       FROM public.treasury_accounts
       WHERE id = $1 AND tenant_id = $2 AND is_active = true
       FOR UPDATE`,
      [account_id, req.user.tenant_id]
    );
    if (!accRows[0]) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'ACCOUNT_NOT_FOUND');
    }

    const current = num(accRows[0].current_balance);
    const value = num(amount);

    if (type === 'payment' && value > current) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'INSUFFICIENT_FUNDS',
        data: { current_balance: current, requested: value },
      });
    }

    const voucherNo = await nextVoucherNo(client, req.user.tenant_id, type);

    const { rows } = await client.query(
      `INSERT INTO public.treasury_transactions
         (tenant_id, account_id, voucher_no, type, amount, method,
          party_type, party_id, party_name, reference, description,
          txn_date, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
               COALESCE($12::date, CURRENT_DATE), $13)
       RETURNING *`,
      [
        req.user.tenant_id,
        account_id,
        voucherNo,
        type,
        value,
        method,
        party_type,
        party_id,
        party_name,
        reference,
        description,
        txn_date,
        req.user.sub,
      ]
    );

    const delta = type === 'receipt' ? value : -value;
    await client.query(
      `UPDATE public.treasury_accounts
       SET current_balance = current_balance + $3
       WHERE id = $1 AND tenant_id = $2`,
      [account_id, req.user.tenant_id, delta]
    );

    await client.query('COMMIT');
    res.status(201).json({
      ok: true,
      data: { ...rows[0], account_name: accRows[0].name },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ treasury/transactions POST:', err.message);
    if (err.code === '23505') return fail(res, 409, 'VOUCHER_DUPLICATE');
    res.status(500).json({ ok: false, error: 'TRANSACTION_CREATE_FAILED' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/summary
// ═══════════════════════════════════════════════════════════════════
router.get('/summary', requirePermission('treasury_view'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    const tenantId = req.user.tenant_id;
    const [balances, today, recent, shifts, lowBalance] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(current_balance), 0) AS total,
                COUNT(*) FILTER (WHERE is_active) AS active_count
         FROM public.treasury_accounts
         WHERE tenant_id = $1`,
        [tenantId]
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE type = 'receipt'), 0) AS receipts,
           COALESCE(SUM(amount) FILTER (WHERE type = 'payment'), 0) AS payments
         FROM public.treasury_transactions
         WHERE tenant_id = $1 AND txn_date = CURRENT_DATE AND status = 'posted'`,
        [tenantId]
      ),
      pool.query(
        `SELECT t.id, t.voucher_no, t.type, t.amount, t.txn_date,
                t.description, t.source_type, t.party_name,
                a.name AS account_name
         FROM public.treasury_transactions t
         JOIN public.treasury_accounts a ON a.id = t.account_id
         WHERE t.tenant_id = $1 AND t.status = 'posted'
         ORDER BY t.created_at DESC
         LIMIT 15`,
        [tenantId]
      ),
      pool.query(
        `SELECT s.id, s.account_id, s.opening_balance, s.opened_at,
                a.name AS account_name
         FROM public.cash_shifts s
         JOIN public.treasury_accounts a ON a.id = s.account_id
         WHERE s.tenant_id = $1 AND s.status = 'open'
         ORDER BY s.opened_at DESC`,
        [tenantId]
      ),
      pool.query(
        `SELECT id, name, current_balance, min_balance
         FROM public.treasury_accounts
         WHERE tenant_id = $1 AND is_active = true
           AND current_balance <= min_balance
         ORDER BY current_balance ASC
         LIMIT 5`,
        [tenantId]
      ),
    ]);

    const receipts = num(today.rows[0]?.receipts);
    const payments = num(today.rows[0]?.payments);

    res.json({
      ok: true,
      data: {
        total_balance: num(balances.rows[0]?.total),
        active_accounts: Number(balances.rows[0]?.active_count || 0),
        today_receipts: receipts,
        today_payments: payments,
        today_net: receipts - payments,
        open_shifts: shifts.rows,
        low_balance_accounts: lowBalance.rows,
        recent: recent.rows,
      },
    });
  } catch (err) {
    console.error('❌ treasury/summary GET:', err.message);
    res.status(500).json({ ok: false, error: 'SUMMARY_FETCH_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/transfers
// ═══════════════════════════════════════════════════════════════════
router.get('/transfers', requirePermission('treasury_view'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT t.*, f.name AS from_name, a.name AS to_name
       FROM public.treasury_transfers t
       JOIN public.treasury_accounts f ON f.id = t.from_account_id
       JOIN public.treasury_accounts a ON a.id = t.to_account_id
       WHERE t.tenant_id = $1
       ORDER BY t.created_at DESC LIMIT 200`,
      [req.user.tenant_id]
    );
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('❌ treasury/transfers GET:', err.message);
    res.status(500).json({ ok: false, error: 'TRANSFERS_FETCH_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  POST /api/treasury/transfers
// ═══════════════════════════════════════════════════════════════════
router.post('/transfers', requirePermission('treasury_manage'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { from_account_id, to_account_id, amount, note } = req.body || {};
  const value = num(amount);
  if (!from_account_id || !to_account_id) return fail(res, 400, 'ACCOUNTS_REQUIRED');
  if (from_account_id === to_account_id) return fail(res, 400, 'SAME_ACCOUNT');
  if (value <= 0) return fail(res, 400, 'INVALID_AMOUNT');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, name, current_balance FROM public.treasury_accounts
       WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND is_active = true
       FOR UPDATE`,
      [req.user.tenant_id, [from_account_id, to_account_id]]
    );
    if (rows.length !== 2) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'ACCOUNT_NOT_FOUND');
    }
    const from = rows.find((r) => r.id === from_account_id);
    if (num(from.current_balance) < value) {
      await client.query('ROLLBACK');
      return fail(res, 409, 'INSUFFICIENT_FUNDS');
    }

    const { rows: tr } = await client.query(
      `INSERT INTO public.treasury_transfers
         (tenant_id, from_account_id, to_account_id, amount, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user.tenant_id, from_account_id, to_account_id, value, note || null, req.user.sub]
    );
    const transfer = tr[0];

    const outNo = await nextVoucherNo(client, req.user.tenant_id, 'payment');
    const inNo = await nextVoucherNo(client, req.user.tenant_id, 'receipt');

    await client.query(
      `INSERT INTO public.treasury_transactions
         (tenant_id, account_id, voucher_no, type, amount, method,
          party_type, description, txn_date, created_by,
          source_type, source_id, source_key)
       VALUES ($1,$2,$3,'payment',$4,'transfer','other',$5,CURRENT_DATE,$6,
               'transfer',$7,'out')`,
      [req.user.tenant_id, from_account_id, outNo, value, note || 'تحويل بين الصناديق', req.user.sub, transfer.id]
    );
    await client.query(
      `INSERT INTO public.treasury_transactions
         (tenant_id, account_id, voucher_no, type, amount, method,
          party_type, description, txn_date, created_by,
          source_type, source_id, source_key)
       VALUES ($1,$2,$3,'receipt',$4,'transfer','other',$5,CURRENT_DATE,$6,
               'transfer',$7,'in')`,
      [req.user.tenant_id, to_account_id, inNo, value, note || 'تحويل بين الصناديق', req.user.sub, transfer.id]
    );

    await client.query(
      `UPDATE public.treasury_accounts SET current_balance = current_balance - $3
       WHERE id = $1 AND tenant_id = $2`,
      [from_account_id, req.user.tenant_id, value]
    );
    await client.query(
      `UPDATE public.treasury_accounts SET current_balance = current_balance + $3
       WHERE id = $1 AND tenant_id = $2`,
      [to_account_id, req.user.tenant_id, value]
    );

    await client.query('COMMIT');
    res.status(201).json({ ok: true, data: transfer });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ treasury/transfers POST:', err.message);
    res.status(500).json({ ok: false, error: 'TRANSFER_FAILED' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/counts
// ═══════════════════════════════════════════════════════════════════
router.get('/counts', requirePermission('treasury_view'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT c.*, a.name AS account_name
       FROM public.cash_counts c
       JOIN public.treasury_accounts a ON a.id = c.account_id
       WHERE c.tenant_id = $1
       ORDER BY c.created_at DESC LIMIT 200`,
      [req.user.tenant_id]
    );
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('❌ treasury/counts GET:', err.message);
    res.status(500).json({ ok: false, error: 'COUNTS_FETCH_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  POST /api/treasury/counts
// ═══════════════════════════════════════════════════════════════════
router.post('/counts', requirePermission('treasury_count'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { account_id, actual_balance, reason } = req.body || {};
  if (!account_id) return fail(res, 400, 'ACCOUNT_REQUIRED');
  const actual = num(actual_balance);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, name, current_balance FROM public.treasury_accounts
       WHERE id = $1 AND tenant_id = $2 AND is_active = true FOR UPDATE`,
      [account_id, req.user.tenant_id]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'ACCOUNT_NOT_FOUND');
    }

    const book = num(rows[0].current_balance);
    const diff = actual - book;
    if (Math.abs(diff) > 0.001 && !String(reason || '').trim()) {
      await client.query('ROLLBACK');
      return fail(res, 400, 'REASON_REQUIRED');
    }

    const { rows: countRows } = await client.query(
      `INSERT INTO public.cash_counts
         (tenant_id, account_id, book_balance, actual_balance, difference,
          reason, counted_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        req.user.tenant_id, account_id, book, actual, diff,
        reason || null, req.user.sub,
      ]
    );

    if (Math.abs(diff) > 0.001) {
      const type = diff > 0 ? 'receipt' : 'payment';
      const voucherNo = await nextVoucherNo(client, req.user.tenant_id, type);
      await client.query(
        `INSERT INTO public.treasury_transactions
           (tenant_id, account_id, voucher_no, type, amount, method,
            party_type, description, txn_date, created_by,
            source_type, source_id, source_key)
         VALUES ($1,$2,$3,$4,$5,'cash','other',$6,CURRENT_DATE,$7,
                 'count',$8,'adjust')`,
        [
          req.user.tenant_id, account_id, voucherNo, type, Math.abs(diff),
          `تسوية جرد: ${reason || ''}`.trim(), req.user.sub, countRows[0].id,
        ]
      );
      await client.query(
        `UPDATE public.treasury_accounts SET current_balance = $3
         WHERE id = $1 AND tenant_id = $2`,
        [account_id, req.user.tenant_id, actual]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ ok: true, data: countRows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ treasury/counts POST:', err.message);
    res.status(500).json({ ok: false, error: 'COUNT_FAILED' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/shifts
// ═══════════════════════════════════════════════════════════════════
router.get('/shifts', requirePermission('treasury_view'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  try {
    const { rows } = await pool.query(
      `SELECT s.*, a.name AS account_name,
              CASE WHEN s.status = 'open' THEN
                s.opening_balance + COALESCE((
                  SELECT SUM(CASE WHEN t.type = 'receipt' THEN t.amount ELSE -t.amount END)
                  FROM public.treasury_transactions t
                  WHERE t.account_id = s.account_id
                    AND t.tenant_id = s.tenant_id
                    AND t.status = 'posted'
                    AND t.created_at >= s.opened_at
                ), 0)
              ELSE s.expected_balance END AS expected_balance
       FROM public.cash_shifts s
       JOIN public.treasury_accounts a ON a.id = s.account_id
       WHERE s.tenant_id = $1
       ORDER BY s.opened_at DESC LIMIT 100`,
      [req.user.tenant_id]
    );
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('❌ treasury/shifts GET:', err.message);
    res.status(500).json({ ok: false, error: 'SHIFTS_FETCH_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  POST /api/treasury/shifts/open
// ═══════════════════════════════════════════════════════════════════
router.post('/shifts/open', requirePermission('treasury_shift'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { account_id, opening_balance } = req.body || {};
  if (!account_id) return fail(res, 400, 'ACCOUNT_REQUIRED');

  try {
    const { rows: accRows } = await pool.query(
      `SELECT id, current_balance FROM public.treasury_accounts
       WHERE id = $1 AND tenant_id = $2 AND is_active = true`,
      [account_id, req.user.tenant_id]
    );
    if (!accRows[0]) return fail(res, 404, 'ACCOUNT_NOT_FOUND');

    const opening =
      opening_balance === undefined || opening_balance === null
        ? num(accRows[0].current_balance)
        : num(opening_balance);

    const { rows } = await pool.query(
      `INSERT INTO public.cash_shifts
         (tenant_id, account_id, user_id, opening_balance, status)
       VALUES ($1,$2,$3,$4,'open') RETURNING *`,
      [req.user.tenant_id, account_id, req.user.sub, opening]
    );
    res.status(201).json({ ok: true, data: rows[0] });
  } catch (err) {
    if (err.code === '23505') return fail(res, 409, 'SHIFT_ALREADY_OPEN');
    console.error('❌ treasury/shifts open:', err.message);
    res.status(500).json({ ok: false, error: 'SHIFT_OPEN_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  POST /api/treasury/shifts/:id/close
// ═══════════════════════════════════════════════════════════════════
router.post('/shifts/:id/close', requirePermission('treasury_shift'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { actual_balance, reason } = req.body || {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: shiftRows } = await client.query(
      `SELECT * FROM public.cash_shifts
       WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, req.user.tenant_id]
    );
    const shift = shiftRows[0];
    if (!shift) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'SHIFT_NOT_FOUND');
    }
    if (shift.status === 'closed') {
      await client.query('ROLLBACK');
      return fail(res, 409, 'SHIFT_ALREADY_CLOSED');
    }

    const { rows: accRows } = await client.query(
      `SELECT id, current_balance FROM public.treasury_accounts
       WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [shift.account_id, req.user.tenant_id]
    );
    if (!accRows[0]) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'ACCOUNT_NOT_FOUND');
    }

    const { rows: sumRows } = await client.query(
      `SELECT
         COALESCE(SUM(amount) FILTER (WHERE type = 'receipt'), 0) AS receipts,
         COALESCE(SUM(amount) FILTER (WHERE type = 'payment'), 0) AS payments
       FROM public.treasury_transactions
       WHERE tenant_id = $1 AND account_id = $2 AND status = 'posted'
         AND created_at >= $3`,
      [req.user.tenant_id, shift.account_id, shift.opened_at]
    );

    const expected =
      num(shift.opening_balance) +
      num(sumRows[0].receipts) -
      num(sumRows[0].payments);
    const actual = num(actual_balance);
    const diff = actual - expected;

    if (Math.abs(diff) > 0.001 && !String(reason || '').trim()) {
      await client.query('ROLLBACK');
      return fail(res, 400, 'REASON_REQUIRED');
    }

    if (Math.abs(diff) > 0.001) {
      const type = diff > 0 ? 'receipt' : 'payment';
      const voucherNo = await nextVoucherNo(client, req.user.tenant_id, type);
      await client.query(
        `INSERT INTO public.treasury_transactions
           (tenant_id, account_id, voucher_no, type, amount, method,
            party_type, description, txn_date, created_by,
            source_type, source_id, source_key)
         VALUES ($1,$2,$3,$4,$5,'cash','other',$6,CURRENT_DATE,$7,
                 'shift',$8,'close')`,
        [
          req.user.tenant_id, shift.account_id, voucherNo, type,
          Math.abs(diff), `تسوية وردية: ${reason || ''}`.trim(),
          req.user.sub, shift.id,
        ]
      );
      await client.query(
        `UPDATE public.treasury_accounts SET current_balance = $3
         WHERE id = $1 AND tenant_id = $2`,
        [shift.account_id, req.user.tenant_id, actual]
      );
    }

    const { rows } = await client.query(
      `UPDATE public.cash_shifts
       SET status = 'closed', expected_balance = $3, actual_balance = $4,
           difference = $5, reason = $6, closed_at = now()
       WHERE id = $1 AND tenant_id = $2 RETURNING *`,
      [
        shift.id, req.user.tenant_id, expected, actual, diff,
        reason || null,
      ]
    );

    await client.query('COMMIT');
    res.json({ ok: true, data: rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ treasury/shifts close:', err.message);
    res.status(500).json({ ok: false, error: 'SHIFT_CLOSE_FAILED' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/report?from=&to=&account_id=
// ═══════════════════════════════════════════════════════════════════
router.get('/report', requirePermission('treasury_report'), async (req, res) => {
  if (!requireTenant(req, res)) return;
  const { from, to, account_id } = req.query;

  try {
    const params = [req.user.tenant_id];
    const where = ['t.tenant_id = $1', "t.status = 'posted'"];
    if (from) {
      params.push(from);
      where.push(`t.txn_date >= $${params.length}::date`);
    }
    if (to) {
      params.push(to);
      where.push(`t.txn_date <= $${params.length}::date`);
    }
    if (account_id) {
      params.push(account_id);
      where.push(`t.account_id = $${params.length}`);
    }

    const [summary, byAccount, daily] = await Promise.all([
      pool.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE type = 'receipt'), 0) AS receipts,
           COALESCE(SUM(amount) FILTER (WHERE type = 'payment'), 0) AS payments,
           COUNT(*) AS count
         FROM public.treasury_transactions t
         WHERE ${where.join(' AND ')}`,
        params
      ),
      pool.query(
        `SELECT a.id, a.name, a.current_balance,
                COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'receipt'), 0) AS receipts,
                COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'payment'), 0) AS payments
         FROM public.treasury_accounts a
         LEFT JOIN public.treasury_transactions t
           ON t.account_id = a.id AND t.tenant_id = a.tenant_id
          AND t.status = 'posted'
          ${from ? 'AND t.txn_date >= $2::date' : ''}
          ${to ? `AND t.txn_date <= $${from ? 3 : 2}::date` : ''}
         WHERE a.tenant_id = $1
         GROUP BY a.id, a.name, a.current_balance
         ORDER BY a.name`,
        [req.user.tenant_id, ...(from ? [from] : []), ...(to ? [to] : [])]
      ),
      pool.query(
        `SELECT t.txn_date,
                COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'receipt'), 0) AS receipts,
                COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'payment'), 0) AS payments
         FROM public.treasury_transactions t
         WHERE ${where.join(' AND ')}
         GROUP BY t.txn_date
         ORDER BY t.txn_date DESC
         LIMIT 60`,
        params
      ),
    ]);

    const s = summary.rows[0] || {};
    res.json({
      ok: true,
      data: {
        totals: {
          receipts: num(s.receipts),
          payments: num(s.payments),
          net: num(s.receipts) - num(s.payments),
          count: Number(s.count || 0),
        },
        by_account: byAccount.rows,
        daily: daily.rows,
      },
    });
  } catch (err) {
    console.error('❌ treasury/report GET:', err.message);
    res.status(500).json({ ok: false, error: 'REPORT_FAILED' });
  }
});

// ═══════════════════════════════════════════════════════════════════
//  GET /api/treasury/organization — لمالك السلسلة (قراءة فقط)
// ═══════════════════════════════════════════════════════════════════
router.get('/organization', optionalAuth, async (req, res) => {
  const user = req.user;
  if (!user?.sub) return fail(res, 401, 'AUTH_REQUIRED');
  if (!['owner', 'org_admin', 'org_accountant', 'developer'].includes(user.role)) {
    return fail(res, 403, 'FORBIDDEN');
  }
  const organizationId =
    user.role === 'developer' ? req.query.organization_id : user.organization_id;
  if (!organizationId) return fail(res, 400, 'ORGANIZATION_REQUIRED');

  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.name,
              COALESCE(SUM(a.current_balance), 0) AS balance,
              COUNT(a.id) FILTER (WHERE a.is_active) AS active_accounts,
              COALESCE((
                SELECT SUM(x.amount) FROM public.treasury_transactions x
                WHERE x.tenant_id = t.id AND x.type = 'receipt'
                  AND x.txn_date = CURRENT_DATE AND x.status = 'posted'
              ), 0) AS receipts_today,
              COALESCE((
                SELECT SUM(x.amount) FROM public.treasury_transactions x
                WHERE x.tenant_id = t.id AND x.type = 'payment'
                  AND x.txn_date = CURRENT_DATE AND x.status = 'posted'
              ), 0) AS payments_today,
              COALESCE((
                SELECT COUNT(*) FROM public.cash_shifts s
                WHERE s.tenant_id = t.id AND s.status = 'open'
              ), 0) AS open_shifts
       FROM public.tenants t
       LEFT JOIN public.treasury_accounts a ON a.tenant_id = t.id
       WHERE t.organization_id = $1
       GROUP BY t.id, t.name
       ORDER BY t.name`,
      [organizationId]
    );

    const branches = rows.map((r) => ({
      tenant_id: r.id,
      name: r.name,
      balance: num(r.balance),
      active_accounts: Number(r.active_accounts || 0),
      receipts_today: num(r.receipts_today),
      payments_today: num(r.payments_today),
      open_shifts: Number(r.open_shifts || 0),
    }));

    res.json({
      ok: true,
      data: {
        branches,
        totals: {
          balance: branches.reduce((s, b) => s + b.balance, 0),
          receipts_today: branches.reduce((s, b) => s + b.receipts_today, 0),
          payments_today: branches.reduce((s, b) => s + b.payments_today, 0),
          branches: branches.length,
        },
      },
    });
  } catch (err) {
    console.error('❌ treasury/organization GET:', err.message);
    res.status(500).json({ ok: false, error: 'ORG_SUMMARY_FAILED' });
  }
});

module.exports = router;
