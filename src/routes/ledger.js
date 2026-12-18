// ═══════════════════════════════════════════════
//  src/routes/ledger.js
//  دفتر الأستاذ — Ledger API
//  ✅ inventory_log = المصدر الوحيد (void-invoice)
// ═══════════════════════════════════════════════

const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const servicePool = require('../db-service');
const { queryAsUser } = require('../db-rls');
const { optionalAuth, JWT_SECRET } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { recordMovement } = require('../services/inventorySync');
const { computeBalance, findLockingPeriod } = require('../services/accounting/ledgerMath');
const { postTreasuryEntry } = require('../services/treasuryPosting');
const { getSettings } = require('../services/settings/settingsService');

const router = express.Router();
router.use(auditMiddleware);

const STATEMENT_SHARE_TTL = process.env.STATEMENT_SHARE_TTL || '30d';

function buildStatementShareToken({
  tenantId,
  organizationId,
  customerId,
  startDate,
  endDate,
}) {
  if (!tenantId || !customerId) return null;

  try {
    return jwt.sign(
      {
        purpose: 'customer_statement_share',
        tenant_id: tenantId,
        organization_id: organizationId || null,
        customer_id: customerId,
        start_date: startDate || null,
        end_date: endDate || null,
      },
      JWT_SECRET,
      {
        expiresIn: STATEMENT_SHARE_TTL,
        issuer: 'qemma',
        audience: 'statement-share',
      }
    );
  } catch (err) {
    console.error('Statement share token error:', err.message);
    return null;
  }
}

// ═══════════════════════════════════════════════
//  🧮 Helper: حساب رصيد حساب من ledger_entries
// ═══════════════════════════════════════════════
async function calculateBalance(user, tenantId, accountId, accountType) {
  const result = await queryAsUser(
    user,
    `SELECT 
       COALESCE(SUM(debit), 0)::numeric AS total_debit,
       COALESCE(SUM(credit), 0)::numeric AS total_credit
     FROM ledger_entries
     WHERE tenant_id = $1
       AND account_id = $2
       AND account_type = $3`,
    [tenantId, accountId, accountType]
  );

  const row = result.rows[0] || { total_debit: 0, total_credit: 0 };
  const totalDebit = Number(row.total_debit) || 0;
  const totalCredit = Number(row.total_credit) || 0;

  const balance = computeBalance(accountType, totalDebit, totalCredit);

  return { balance, totalDebit, totalCredit };
}

// ═══════════════════════════════════════════════
//  🔄 Helper: تحديث cache الرصيد في customers/suppliers
// ═══════════════════════════════════════════════
async function refreshAccountCache(user, tenantId, accountId, accountType) {
  try {
    const { balance } = await calculateBalance(user, tenantId, accountId, accountType);

    const table = accountType === 'customer' ? 'customers' : 'suppliers';
    if (accountType !== 'customer' && accountType !== 'supplier') {
      return { success: true, balance };
    }

    await queryAsUser(
      user,
      `UPDATE ${table}
       SET balance = $1, updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3`,
      [balance, accountId, tenantId]
    );

    return { success: true, balance };
  } catch (err) {
    console.error('⚠️ refreshAccountCache error:', err.message);
    return { success: false, error: err.message };
  }
}

// ═══════════════════════════════════════════════
//  🧮 Helper: تحديث cache رصيد (عبر client — للـ transaction)
// ═══════════════════════════════════════════════
async function refreshBalanceCache(client, user, tenantId, accountId, accountType) {
  const table = accountType === 'customer' ? 'customers' : 'suppliers';
  if (!['customer', 'supplier'].includes(accountType)) return;

  const sign = accountType === 'customer'
    ? 'debit - credit'
    : 'credit - debit';

  await client.query(
    `UPDATE ${table}
     SET balance = COALESCE(
       (SELECT COALESCE(SUM(${sign}), 0)
        FROM ledger_entries
        WHERE tenant_id = $1 AND account_id = $2 AND account_type = $3),
       0
     ), updated_at = NOW()
     WHERE id = $2 AND tenant_id = $1`,
    [tenantId, accountId, accountType]
  );
}

// ═══════════════════════════════════════════════
//  🔒 Helper: التحقق من قفل الفترة
// ═══════════════════════════════════════════════
async function checkPeriodLock(user, tenantId, entryDate) {
  const result = await queryAsUser(
    user,
    `SELECT id, period_start, period_end, status
     FROM accounting_periods
     WHERE tenant_id = $1
       AND period_start <= $2
       AND period_end >= $2
       AND status IN ('closed', 'locked')
     LIMIT 1`,
    [tenantId, entryDate]
  );

  return findLockingPeriod(result.rows, entryDate);
}

// ═══════════════════════════════════════════════
//  GET /api/ledger/rls/list — قائمة القيود
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const {
      entry_type,
      account_type,
      account_id,
      start_date,
      end_date,
      limit = 200,
    } = req.query;

    let whereClause = 'WHERE 1=1';
    const params = [];

    if (entry_type) {
      params.push(entry_type);
      whereClause += ` AND entry_type = $${params.length}`;
    }
    if (account_type) {
      params.push(account_type);
      whereClause += ` AND account_type = $${params.length}`;
    }
    if (account_id) {
      params.push(account_id);
      whereClause += ` AND account_id = $${params.length}`;
    }
    if (start_date) {
      params.push(start_date);
      whereClause += ` AND entry_date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      whereClause += ` AND entry_date <= $${params.length}`;
    }

    params.push(Math.min(parseInt(limit) || 200, 500));

    const result = await queryAsUser(
      user,
      `SELECT *
       FROM ledger_entries
       ${whereClause}
       ORDER BY entry_date DESC, created_at DESC
       LIMIT $${params.length}`,
      params
    );

    res.json({
      ok: true,
      count: result.rows.length,
      data: result.rows,
    });
  } catch (err) {
    console.error('GET /ledger/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/ledger/rls/accounts
// ═══════════════════════════════════════════════
router.get('/rls/accounts', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const [customersRes, suppliersRes, balancesRes] = await Promise.all([
      queryAsUser(
        user,
        `SELECT * FROM customers WHERE tenant_id = $1 ORDER BY full_name`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `SELECT * FROM suppliers WHERE tenant_id = $1 ORDER BY name`,
        [tenantId]
      ),
      queryAsUser(
        user,
        `SELECT account_id, account_type,
                COALESCE(SUM(debit), 0)  AS total_debit,
                COALESCE(SUM(credit), 0) AS total_credit
         FROM ledger_entries
         WHERE tenant_id = $1
         GROUP BY account_id, account_type`,
        [tenantId]
      ),
    ]);

    const balanceMap = {};
    (balancesRes.rows || []).forEach((b) => {
      const k = `${b.account_type}_${b.account_id}`;
      balanceMap[k] = {
        debit: Number(b.total_debit) || 0,
        credit: Number(b.total_credit) || 0,
      };
    });

    const customers = (customersRes.rows || []).map((c) => {
      const b = balanceMap[`customer_${c.id}`] || { debit: 0, credit: 0 };
      return {
        ...c,
        name: c.full_name,
        type: 'customer',
        balance: b.debit - b.credit,
        cached_balance: c.balance,
      };
    });

    const suppliers = (suppliersRes.rows || []).map((s) => {
      const b = balanceMap[`supplier_${s.id}`] || { debit: 0, credit: 0 };
      return {
        ...s,
        type: 'supplier',
        balance: b.credit - b.debit,
        cached_balance: s.balance,
      };
    });

    res.json({
      ok: true,
      customers,
      suppliers,
      all: [...customers, ...suppliers],
    });
  } catch (err) {
    console.error('GET /ledger/rls/accounts error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/ledger/rls/balance/:accountId
// ═══════════════════════════════════════════════
router.get('/rls/balance/:accountId', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { accountType = 'customer' } = req.query;
    const tenantId = user.tenant_id;

    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const balanceData = await calculateBalance(
      user,
      tenantId,
      req.params.accountId,
      accountType
    );

    res.json({
      ok: true,
      accountId: req.params.accountId,
      accountType,
      ...balanceData,
    });
  } catch (err) {
    console.error('GET /ledger/rls/balance error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/ledger/rls/statement/:accountId
// ═══════════════════════════════════════════════
router.get('/rls/statement/:accountId', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { accountType = 'customer', start_date, end_date } = req.query;
    const tenantId = user.tenant_id;

    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    let openingBalance = 0;

    if (start_date) {
      const openingRes = await queryAsUser(
        user,
        `SELECT
           COALESCE(SUM(debit), 0)::numeric AS total_debit,
           COALESCE(SUM(credit), 0)::numeric AS total_credit
         FROM ledger_entries
         WHERE tenant_id = $1
           AND account_id = $2
           AND account_type = $3
           AND entry_date < $4`,
        [tenantId, req.params.accountId, accountType, start_date]
      );

      const row = openingRes.rows[0] || {};
      const totalDebit = Number(row.total_debit) || 0;
      const totalCredit = Number(row.total_credit) || 0;

      if (accountType === 'customer') {
        openingBalance = totalDebit - totalCredit;
      } else if (accountType === 'supplier') {
        openingBalance = totalCredit - totalDebit;
      } else {
        openingBalance = totalDebit - totalCredit;
      }
    }

    let whereClause = 'WHERE tenant_id = $1 AND account_id = $2 AND account_type = $3';
    const params = [tenantId, req.params.accountId, accountType];

    if (start_date) {
      params.push(start_date);
      whereClause += ` AND entry_date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      whereClause += ` AND entry_date <= $${params.length}`;
    }

    const result = await queryAsUser(
      user,
      `SELECT *
       FROM ledger_entries
       ${whereClause}
       ORDER BY entry_date ASC, created_at ASC`,
      params
    );

    let runningBalance = openingBalance;

    const statement = result.rows.map((entry) => {
      const debit = Number(entry.debit) || 0;
      const credit = Number(entry.credit) || 0;

      if (accountType === 'customer') {
        runningBalance += debit - credit;
      } else if (accountType === 'supplier') {
        runningBalance += credit - debit;
      } else {
        runningBalance += debit - credit;
      }

      return { ...entry, running_balance: runningBalance };
    });

    if (start_date && openingBalance !== 0) {
      statement.unshift({
        id: '__opening__',
        entry_date: start_date,
        entry_type: 'opening',
        description: 'رصيد افتتاحي',
        debit: accountType === 'customer' && openingBalance > 0 ? openingBalance : 0,
        credit: accountType === 'customer' && openingBalance < 0 ? Math.abs(openingBalance) : 0,
        running_balance: openingBalance,
        is_opening: true,
      });
    }

    const summary = result.rows.reduce(
      (acc, e) => {
        acc.total_debit += Number(e.debit) || 0;
        acc.total_credit += Number(e.credit) || 0;
        return acc;
      },
      { total_debit: 0, total_credit: 0 }
    );

    summary.opening_balance = openingBalance;
    summary.closing_balance = runningBalance;
    summary.balance = runningBalance;
    summary.entries_count = statement.length;

    const shareToken =
      String(accountType).toLowerCase() === 'customer'
        ? buildStatementShareToken({
            tenantId,
            organizationId: user.organization_id || null,
            customerId: req.params.accountId,
            startDate: start_date || null,
            endDate: end_date || null,
          })
        : null;

    res.json({
      ok: true,
      accountId: req.params.accountId,
      accountType,
      opening_balance: openingBalance,
      closing_balance: runningBalance,
      statement,
      summary,
      share_token: shareToken,
    });
  } catch (err) {
    console.error('GET /ledger/rls/statement error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/ledger/public/statement/:token
//  عرض كشف حساب العميل عبر رابط موقّع (بدون تسجيل دخول)
// ═══════════════════════════════════════════════
router.get('/public/statement/:token', async (req, res) => {
  try {
    let payload;
    try {
      payload = jwt.verify(req.params.token, JWT_SECRET, {
        issuer: 'qemma',
        audience: 'statement-share',
      });
    } catch {
      return res.status(404).json({ ok: false, error: 'statement_not_found' });
    }

    if (
      payload?.purpose !== 'customer_statement_share' ||
      !payload.customer_id ||
      !payload.tenant_id
    ) {
      return res.status(404).json({ ok: false, error: 'statement_not_found' });
    }

    const tenantId = payload.tenant_id;
    const accountId = payload.customer_id;
    const accountType = 'customer';
    const startDate = payload.start_date || null;
    const endDate = payload.end_date || null;

    const customerRes = await servicePool.query(
      `SELECT id, full_name, phone
       FROM customers
       WHERE id = $1 AND tenant_id = $2
       LIMIT 1`,
      [accountId, tenantId]
    );

    const account = customerRes.rows[0];
    if (!account) {
      return res.status(404).json({ ok: false, error: 'statement_not_found' });
    }

    let openingBalance = 0;

    if (startDate) {
      const openingRes = await servicePool.query(
        `SELECT
           COALESCE(SUM(debit), 0)::numeric AS total_debit,
           COALESCE(SUM(credit), 0)::numeric AS total_credit
         FROM ledger_entries
         WHERE tenant_id = $1
           AND account_id = $2
           AND account_type = $3
           AND entry_date < $4`,
        [tenantId, accountId, accountType, startDate]
      );

      const openingRow = openingRes.rows[0] || {};
      openingBalance =
        (Number(openingRow.total_debit) || 0) -
        (Number(openingRow.total_credit) || 0);
    }

    let whereClause = 'WHERE tenant_id = $1 AND account_id = $2 AND account_type = $3';
    const params = [tenantId, accountId, accountType];

    if (startDate) {
      params.push(startDate);
      whereClause += ` AND entry_date >= $${params.length}`;
    }
    if (endDate) {
      params.push(endDate);
      whereClause += ` AND entry_date <= $${params.length}`;
    }

    const result = await servicePool.query(
      `SELECT *
       FROM ledger_entries
       ${whereClause}
       ORDER BY entry_date ASC, created_at ASC`,
      params
    );

    let runningBalance = openingBalance;

    const statement = result.rows.map((entry) => {
      const debit = Number(entry.debit) || 0;
      const credit = Number(entry.credit) || 0;
      runningBalance += debit - credit;

      return {
        id: entry.id,
        date: entry.entry_date,
        type: entry.entry_type,
        description: entry.description || '',
        debit,
        credit,
        balance: runningBalance,
        reference_number: entry.reference_number || null,
      };
    });

    if (startDate && openingBalance !== 0) {
      statement.unshift({
        id: '__opening__',
        date: startDate,
        type: 'opening',
        description: '',
        debit: openingBalance > 0 ? openingBalance : 0,
        credit: openingBalance < 0 ? Math.abs(openingBalance) : 0,
        balance: openingBalance,
        reference_number: null,
      });
    }

    const totals = result.rows.reduce(
      (acc, entry) => {
        acc.totalDebit += Number(entry.debit) || 0;
        acc.totalCredit += Number(entry.credit) || 0;
        return acc;
      },
      { totalDebit: 0, totalCredit: 0 }
    );

    const { settings } = await getSettings('tenant', {
      tenantId,
      privileged: true,
    });
    const printSettings = {
      header: settings.invoice_header || '',
      footer: settings.invoice_footer || '',
      currency: settings.currency || null,
      currencySymbol: settings.currency_symbol || null,
      store: {
        name: settings.name || '',
        phone: settings.phone || '',
        address: settings.address || '',
        logo: settings.logo || '',
      },
    };

    const lang = String(req.query.lang || 'ar')
      .toLowerCase()
      .startsWith('en')
      ? 'en'
      : 'ar';

    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.json({
      ok: true,
      data: {
        account: {
          id: account.id,
          full_name: account.full_name || '',
          phone: account.phone || '',
        },
        account_type: accountType,
        start_date: startDate,
        end_date: endDate,
        opening_balance: openingBalance,
        closing_balance: runningBalance,
        statement,
        summary: {
          totalDebit: totals.totalDebit,
          totalCredit: totals.totalCredit,
          balance: runningBalance,
          openingBalance,
        },
        print_settings: printSettings,
        lang,
        expires_at: payload.exp
          ? new Date(payload.exp * 1000).toISOString()
          : null,
      },
    });
  } catch (err) {
    console.error('GET /ledger/public/statement error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls — إدراج قيد
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, idempotencyMiddleware, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const {
      account_id,
      account_type,
      account_category,
      entry_type,
      reference_id,
      reference_number,
      debit = 0,
      credit = 0,
      description,
      entry_date,
      metadata = {},
      tax_amount = 0,
      tax_rate = 0,
      subtotal = 0,
    } = req.body;

    if (!account_type || !entry_type) {
      return res.status(400).json({
        ok: false,
        error: 'account_type and entry_type are required',
      });
    }

    if (Number(debit) <= 0 && Number(credit) <= 0) {
      return res.status(400).json({
        ok: false,
        error: 'يجب تحديد debit أو credit بقيمة موجبة',
      });
    }

    if (Number(debit) > 0 && Number(credit) > 0) {
      return res.status(400).json({
        ok: false,
        error: 'لا يمكن تحديد debit و credit معاً',
      });
    }

    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    const finalDate = entry_date || new Date().toISOString().split('T')[0];

    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required in token' });
    }

    const lockedPeriod = await checkPeriodLock(user, tenantId, finalDate);
    if (lockedPeriod) {
      return res.status(409).json({
        ok: false,
        error: 'LOCKED_PERIOD',
        message: `الفترة من ${lockedPeriod.period_start} إلى ${lockedPeriod.period_end} مقفولة`,
      });
    }

    const result = await queryAsUser(
      user,
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type, account_category,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata,
         tax_amount, tax_rate, subtotal)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING *`,
      [
        tenantId,
        organizationId,
        account_id || null,
        account_type,
        account_category || null,
        entry_type,
        reference_id || null,
        reference_number || null,
        Number(debit) || 0,
        Number(credit) || 0,
        description || null,
        finalDate,
        JSON.stringify(metadata),
        Number(tax_amount) || 0,
        Number(tax_rate) || 0,
        Number(subtotal) || 0,
      ]
    );

    const entry = result.rows[0];

    await req.audit({
      action: 'create',
      tableName: 'ledger_entries',
      recordId: entry.id,
      newData: entry,
    });

    let cacheUpdate = null;
    if (account_id && ['customer', 'supplier'].includes(account_type)) {
      cacheUpdate = await refreshAccountCache(user, tenantId, account_id, account_type);
    }

    res.status(201).json({
      ok: true,
      data: entry,
      cache: cacheUpdate,
    });
  } catch (err) {
    console.error('POST /ledger/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls/record-invoice
// ═══════════════════════════════════════════════
router.post('/rls/record-invoice', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const {
      accountId,
      accountType,
      invoiceId,
      invoiceNumber,
      total,
      subtotal = 0,
      taxAmount = 0,
      taxRate = 0,
      description,
      entryDate,
    } = req.body;

    if (!accountId || !accountType || !total) {
      return res.status(400).json({
        ok: false,
        error: 'accountId, accountType, total are required',
      });
    }

    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    const finalDate = entryDate || new Date().toISOString().split('T')[0];

    const isCustomer = accountType === 'customer';

    const result = await queryAsUser(
      user,
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata,
         tax_amount, tax_rate, subtotal)
       VALUES ($1, $2, $3, $4, 'invoice', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        tenantId,
        organizationId,
        accountId,
        accountType,
        invoiceId || null,
        invoiceNumber || null,
        isCustomer ? Number(total) : 0,
        isCustomer ? 0 : Number(total),
        description || `${isCustomer ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} ${invoiceNumber || ''}`,
        finalDate,
        JSON.stringify({
          invoice_number: invoiceNumber,
          subtotal,
          tax_amount: taxAmount,
          tax_rate: taxRate,
        }),
        Number(taxAmount) || 0,
        Number(taxRate) || 0,
        Number(subtotal) || 0,
      ]
    );

    await req.audit({
      action: 'create',
      tableName: 'ledger_entries',
      recordId: result.rows[0].id,
      newData: result.rows[0],
    });

    const cacheUpdate = await refreshAccountCache(user, tenantId, accountId, accountType);

    res.status(201).json({
      ok: true,
      data: result.rows[0],
      cache: cacheUpdate,
    });
  } catch (err) {
    console.error('POST /ledger/rls/record-invoice error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls/record-payment — قيد دفعة
// ═══════════════════════════════════════════════
router.post('/rls/record-payment', optionalAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      client.release();
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const {
      accountId,
      accountType,
      amount,
      paymentType,
      notes,
      invoiceId,
      invoiceNumber,
      invoiceType,
      entryDate,
    } = req.body;

    if (!accountId || !accountType || !amount) {
      client.release();
      return res.status(400).json({
        ok: false,
        error: 'accountId, accountType, amount are required',
      });
    }

    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    const finalDate = entryDate || new Date().toISOString().split('T')[0];
    const numAmount = Number(amount);

    const isCustomer = accountType === 'customer';

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

    // ─── 1. إدراج القيد ───
    const entryRes = await client.query(
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata)
       VALUES ($1, $2, $3, $4, 'payment', $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        tenantId,
        organizationId,
        accountId,
        accountType,
        invoiceId || null,
        invoiceNumber || null,
        isCustomer ? 0 : numAmount,
        isCustomer ? numAmount : 0,
        notes || (isCustomer ? 'استلام من عميل' : 'دفع لمورد'),
        finalDate,
        JSON.stringify({
          payment_type: paymentType || 'cash',
          invoice_id: invoiceId || null,
          invoice_number: invoiceNumber || null,
          invoice_type: invoiceType || null,
        }),
      ]
    );
    const entry = entryRes.rows[0];

    // ─── 2. تحديث الفاتورة ───
    let invoiceUpdate = null;

    if (invoiceNumber) {
      const table = isCustomer ? 'sales_invoices' : 'purchase_invoices';

      const invRes = await client.query(
        `SELECT id, paid, total, remaining
         FROM ${table}
         WHERE invoice_number = $1 AND tenant_id = $2`,
        [invoiceNumber, tenantId]
      );

      if (invRes.rows.length > 0) {
        const inv = invRes.rows[0];
        const newPaid = Number(inv.paid || 0) + numAmount;
        const newRemaining = Math.max(0, Number(inv.total || 0) - newPaid);
        const newStatus = newRemaining <= 0 ? 'paid' : 'pending';

        await client.query(
          `UPDATE ${table}
           SET paid = $1,
               remaining = $2,
               status = $3,
               updated_at = NOW()
           WHERE id = $4 AND tenant_id = $5`,
          [newPaid, newRemaining, newStatus, inv.id, tenantId]
        );

        invoiceUpdate = {
          invoiceId: inv.id,
          invoiceNumber,
          paid: newPaid,
          remaining: newRemaining,
          status: newStatus,
        };
      }
    }

    // ─── 3. تحديث cache الرصيد ───
    await refreshBalanceCache(client, user, tenantId, accountId, accountType);

    const balanceRes = await client.query(
      `SELECT balance FROM ${isCustomer ? 'customers' : 'suppliers'}
       WHERE id = $1 AND tenant_id = $2`,
      [accountId, tenantId]
    );
    const newBalance = balanceRes.rows[0]?.balance || 0;

    // 🏦 الخزينة: ترحيل دفعة التسوية (عميل ⇒ قبض · مورد ⇒ صرف)
    await postTreasuryEntry(client, {
      tenantId,
      userId: user.sub,
      type: isCustomer ? 'receipt' : 'payment',
      amount: numAmount,
      method: ['cash', 'card', 'transfer', 'cheque'].includes(paymentType)
        ? paymentType
        : 'cash',
      partyType: isCustomer ? 'customer' : 'supplier',
      partyId: accountId,
      reference: invoiceNumber || `LEDGER-${String(entry.id).slice(0, 8)}`,
      description:
        notes || (isCustomer ? 'تسوية حساب عميل' : 'تسوية حساب مورد'),
      txnDate: finalDate,
      sourceType: 'ledger_payment',
      sourceId: entry.id,
      sourceKey: 'payment',
    });

    await client.query('COMMIT');

    await req.audit({
      action: 'create',
      tableName: 'ledger_entries',
      recordId: entry.id,
      newData: entry,
    });

    res.status(201).json({
      ok: true,
      data: entry,
      invoice: invoiceUpdate,
      cache: { success: true, balance: newBalance },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /ledger/rls/record-payment error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls/record-return — قيد مرتجع
// ═══════════════════════════════════════════════
router.post('/rls/record-return', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const {
      accountId,
      accountType,
      returnId,
      returnNumber,
      total,
      returnType,
      description,
      entryDate,
    } = req.body;

    if (!accountId || !accountType || !total) {
      return res.status(400).json({
        ok: false,
        error: 'accountId, accountType, total are required',
      });
    }

    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    const finalDate = entryDate || new Date().toISOString().split('T')[0];

    const isCustomer = accountType === 'customer';

    const result = await queryAsUser(
      user,
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata)
       VALUES ($1, $2, $3, $4, 'return', $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        tenantId,
        organizationId,
        accountId,
        accountType,
        returnId || null,
        returnNumber || null,
        isCustomer ? 0 : Number(total),
        isCustomer ? Number(total) : 0,
        description || `${isCustomer ? 'مرتجع مبيعات' : 'مرتجع مشتريات'} ${returnNumber || ''}`,
        finalDate,
        JSON.stringify({ return_type: returnType || (isCustomer ? 'sales_return' : 'purchase_return') }),
      ]
    );

    await req.audit({
      action: 'create',
      tableName: 'ledger_entries',
      recordId: result.rows[0].id,
      newData: result.rows[0],
    });

    const cacheUpdate = await refreshAccountCache(user, tenantId, accountId, accountType);

    res.status(201).json({
      ok: true,
      data: result.rows[0],
      cache: cacheUpdate,
    });
  } catch (err) {
    console.error('POST /ledger/rls/record-return error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls/void-invoice
//  ✅ إلغاء فاتورة (قيد عكسي + إرجاع مخزون + تحديث حالة)
//  ✅ inventory_log = المصدر الوحيد
// ═══════════════════════════════════════════════
router.post('/rls/void-invoice', optionalAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      client.release();
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      client.release();
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const {
      invoiceId, invoiceNumber, customerId,
      total, reason, entryDate,
    } = req.body;

    if (!reason || reason.trim().length < 5) {
      client.release();
      return res.status(400).json({ ok: false, error: 'REASON_REQUIRED' });
    }
    if (!invoiceId || !customerId || !total) {
      client.release();
      return res.status(400).json({
        ok: false,
        error: 'invoiceId, customerId, total are required',
      });
    }

    const finalDate = entryDate || new Date().toISOString().split('T')[0];

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

    // 1. التحقق من قفل الفترة
    const lockRes = await client.query(
      `SELECT id FROM accounting_periods
       WHERE tenant_id = $1
         AND period_start <= $2
         AND period_end >= $2
         AND status IN ('closed', 'locked')
       LIMIT 1`,
      [tenantId, finalDate]
    );
    if (lockRes.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ ok: false, error: 'LOCKED_PERIOD' });
    }

    // 2. جلب أصناف الفاتورة
    const itemsRes = await client.query(
      `SELECT * FROM sales_invoice_items WHERE invoice_id = $1`,
      [invoiceId]
    );

    // 3. قيد عكسي (credit على العميل)
    await client.query(
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata)
       VALUES ($1, $2, $3, 'customer', 'return', $4, $5,
               0, $6, $7, $8, $9)`,
      [
        tenantId,
        user.organization_id || null,
        customerId,
        invoiceId,
        invoiceNumber,
        Number(total),
        `إلغاء فاتورة ${invoiceNumber} — ${reason}`,
        finalDate,
        JSON.stringify({
          type: 'void',
          original_invoice: invoiceNumber,
          reason,
          voided_by: user.email,
        }),
      ]
    );

    // 4. إرجاع المخزون (void = إرجاع)
    // ✅ inventory_log = المصدر الوحيد
    // ✅ stock + product_units يُزامنان تلقائياً
    for (const item of itemsRes.rows) {
      if (!item.product_id || !item.unit_id) continue;

      await recordMovement(client, {
        tenantId,
        organizationId: user.organization_id || null,
        productId: item.product_id,
        productName: item.product_name,
        unitId: item.unit_id,
        changeAmount: Math.abs(Number(item.quantity || 0)),  // ← إرجاع
        entryType: 'void_sale',
        reason: `إلغاء فاتورة ${invoiceNumber} — ${reason}`,
        referenceId: invoiceId,
        referenceNumber: invoiceNumber,
        unitCost: Number(item.price || 0),
        createdBy: user.sub,
        createdByName: user.email,
        date: finalDate,
      });
    }

    // 5. تحديث حالة الفاتورة
    await client.query(
      `UPDATE sales_invoices
       SET status = 'cancelled',
           remaining = 0,
           notes = COALESCE(notes, '') || ' [ملغاة]',
           updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      [invoiceId, tenantId]
    );

    // 6. تحديث cache الرصيد
    await refreshBalanceCache(client, user, tenantId, customerId, 'customer');

    await client.query('COMMIT');

    await req.audit({
      action: 'void',
      tableName: 'ledger_entries',
      recordId: invoiceId,
      newData: { invoiceNumber, reason, total },
    });

    res.json({ ok: true, invoiceId, voided: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /ledger/rls/void-invoice error:', err.message);

    // ✅ Business errors
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code || 'business_error',
        message: err.message,
        ...(err.details && { details: err.details }),
      });
    }

    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls/expense — قيد مصروف
// ═══════════════════════════════════════════════
router.post('/rls/expense', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const {
      entryId, entryType, amount,
      description, entryDate, metadata = {},
    } = req.body;

    if (!entryId) {
      return res.status(400).json({ ok: false, error: 'entryId is required' });
    }
    if (!amount || Number(amount) <= 0) {
      return res.status(400).json({ ok: false, error: 'amount must be > 0' });
    }

    const finalDate = entryDate || new Date().toISOString().split('T')[0];
    const referenceNumber = `EXP-${String(entryType || 'GEN').toUpperCase()}-${Date.now()
      .toString()
      .slice(-6)}`;

    const result = await queryAsUser(
      user,
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata)
       VALUES ($1, $2, NULL, 'expense', 'expense', $3, $4,
               $5, 0, $6, $7, $8)
       RETURNING *`,
      [
        tenantId,
        user.organization_id || null,
        entryId,
        referenceNumber,
        Number(amount),
        description || null,
        finalDate,
        JSON.stringify({ expense_type: entryType, ...metadata }),
      ]
    );

    await req.audit({
      action: 'create',
      tableName: 'ledger_entries',
      recordId: result.rows[0].id,
      newData: result.rows[0],
    });

    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('POST /ledger/rls/expense error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/ledger/rls/:id — حذف قيد
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;

    const fetchRes = await queryAsUser(
      user,
      `SELECT id, account_id, account_type, is_locked
       FROM ledger_entries
       WHERE id = $1 AND tenant_id = $2`,
      [req.params.id, tenantId]
    );

    if (fetchRes.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Entry not found or access denied' });
    }

    const entry = fetchRes.rows[0];

    if (entry.is_locked) {
      return res.status(409).json({ ok: false, error: 'LOCKED_PERIOD' });
    }

    await queryAsUser(
      user,
      `DELETE FROM ledger_entries WHERE id = $1 AND tenant_id = $2`,
      [req.params.id, tenantId]
    );

    if (entry.account_id && ['customer', 'supplier'].includes(entry.account_type)) {
      await refreshAccountCache(user, tenantId, entry.account_id, entry.account_type);
    }

    await req.audit({
      action: 'delete',
      tableName: 'ledger_entries',
      recordId: req.params.id,
      oldData: entry,
    });

    res.json({ ok: true, deleted_id: req.params.id });
  } catch (err) {
    console.error('DELETE /ledger/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/ledger/rls/recalc-all
// ═══════════════════════════════════════════════
router.post('/rls/recalc-all', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const [customersRes, suppliersRes] = await Promise.all([
      queryAsUser(user, `SELECT id FROM customers WHERE tenant_id = $1`, [tenantId]),
      queryAsUser(user, `SELECT id FROM suppliers WHERE tenant_id = $1`, [tenantId]),
    ]);

    let processed = 0;
    let errors = 0;

    for (const c of customersRes.rows || []) {
      const r = await refreshAccountCache(user, tenantId, c.id, 'customer');
      r.success ? processed++ : errors++;
    }
    for (const s of suppliersRes.rows || []) {
      const r = await refreshAccountCache(user, tenantId, s.id, 'supplier');
      r.success ? processed++ : errors++;
    }

    res.json({
      ok: true,
      processed,
      errors,
      message: `تم تحديث ${processed} حساب`,
    });
  } catch (err) {
    console.error('POST /ledger/rls/recalc-all error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;