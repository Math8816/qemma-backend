// backend-patches/services/treasuryPosting.js
// ═══════════════════════════════════════════════════════════════════
// treasuryPosting — ترحيل حركة نقدية من مصدر آخر
//  يُستخدم داخل معاملة (client) موجودة — لا يفتح/يغلق معاملة.
//
//  الاستخدام (مثال من مسار المبيعات):
//    await postTreasuryEntry(client, {
//      tenantId, userId,
//      accountId: cashAccountId,
//      type: 'receipt', amount: paid,
//      method: 'cash', partyType: 'customer',
//      partyId: customerId, partyName: customerName,
//      reference: invoiceNumber,
//      description: 'تحصيل فاتورة بيع',
//    });
// ═══════════════════════════════════════════════════════════════════

const METHODS = new Set(['cash', 'card', 'transfer', 'cheque']);
const crypto = require('crypto');

async function nextVoucherNo(client, tenantId, type) {
  const prefix = type === 'receipt' ? 'RCV' : 'PAY';
  await client.query(
    `SELECT pg_advisory_xact_lock(
       hashtext('treasury_voucher'),
       hashtext($1::text)
     )`,
    [`${tenantId}:${type}`]
  );
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(
 NULLIF(regexp_replace(voucher_no, '^[A-Z]+-', ''), '')::int
 ), 0) AS last
 FROM public.treasury_transactions
 WHERE tenant_id = $1 AND type = $2`,
    [tenantId, type]
  );
  const next = Number(rows[0]?.last || 0) + 1;
  return `${prefix}-${String(next).padStart(5, '0')}`;
}

/**
 * @param {import('pg').PoolClient} client — معاملة مفتوحة
 * @returns {Promise<object|null>} الحركة أو null إن لا صندوق
 */
async function postTreasuryEntry(client, {
  tenantId,
  userId = null,
  accountId = null,
  type,
  amount,
  method = 'cash',
  partyType = 'other',
  partyId = null,
  partyName = null,
  reference = null,
  description = null,
  txnDate = null,
  sourceType = null,
  sourceId = null,
  sourceKey = null,
}) {
  const value = Number(amount) || 0;
  if (!tenantId || !type || !['receipt', 'payment'].includes(type)) return null;
  if (!(value > 0)) return null;
  if (!METHODS.has(method)) return null;

  // 0) منع تكرار نفس المصدر قبل فحص الرصيد (idempotency)
  if (sourceType && sourceId && sourceKey) {
    const existing = await client.query(
      `SELECT 1 FROM public.treasury_transactions
        WHERE tenant_id = $1 AND source_type = $2
          AND source_id = $3 AND source_key = $4
        LIMIT 1`,
      [tenantId, sourceType, sourceId, sourceKey]
    );
    if (existing.rows.length > 0) return null;
  }

  // 1) تحديد الصندوق المناسب لطريقة الدفع
  let account = accountId || process.env.TREASURY_DEFAULT_ACCOUNT_ID || null;
  if (!account) {
    const accountType = method === 'cash' ? 'cash' : 'bank';
    const { rows } = await client.query(
      `SELECT id FROM public.treasury_accounts
        WHERE tenant_id = $1 AND is_active = true AND type = $2
        ORDER BY created_at ASC LIMIT 1`,
      [tenantId, accountType]
    );
    account = rows[0]?.id || null;
  }
  if (!account) {
    const err = new Error(
      method === 'cash'
        ? 'لا يوجد صندوق نقدي نشط — أضف صندوقًا أولًا'
        : 'لا يوجد حساب بنكي نشط — أضف حسابًا بنكيًا أولًا'
    );
    err.statusCode = 409;
    err.code = 'treasury_account_required';
    throw err;
  }

  // جلب اسم الجهة تلقائيًا إن لم يُمرَّر
  if (!partyName && partyId && ['customer', 'supplier'].includes(partyType)) {
    const table = partyType === 'customer' ? 'customers' : 'suppliers';
    const nameColumn = partyType === 'customer' ? 'full_name' : 'name';

    await client.query('SAVEPOINT party_lookup');
    try {
      const { rows: partyRows } = await client.query(
        `SELECT${nameColumn} AS name
 FROM public.${table}
 WHERE id = $1 AND tenant_id = $2`,
        [partyId, tenantId]
      );
      partyName = partyRows[0]?.name || null;
      await client.query('RELEASE SAVEPOINT party_lookup');
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT party_lookup').catch(() => {});
      console.warn(
        'treasury party lookup failed (non-fatal):',
        err.code,
        err.message
      );
      partyName = null;
    }
  }

  // 2) قفل الصندوق وفحص الرصيد
  const { rows: accRows } = await client.query(
    `SELECT id, name, current_balance
 FROM public.treasury_accounts
 WHERE id = $1 AND tenant_id = $2 AND is_active = true
 FOR UPDATE`,
    [account, tenantId]
  );
  if (!accRows[0]) {
    const err = new Error('حساب الخزينة المحدد غير نشط أو غير موجود');
    err.statusCode = 409;
    err.code = 'treasury_account_required';
    throw err;
  }

  const current = Number(accRows[0].current_balance) || 0;
  if (type === 'payment' && value > current) {
    const err = new Error(
      `رصيد الخزينة غير كافٍ للصرف — المتاح ${current.toFixed(3)} والمطلوب ${value.toFixed(3)}`
    );
    err.statusCode = 409;
    err.code = 'insufficient_treasury_balance';
    err.details = { available: current, required: value };
    throw err;
  }

  // 3) الترقيم والإدراج
  const voucherNo = await nextVoucherNo(client, tenantId, type);
  const { rows } = await client.query(
    `INSERT INTO public.treasury_transactions
 (tenant_id, account_id, voucher_no, type, amount, method,
 party_type, party_id, party_name, reference, description,
 txn_date, created_by, source_type, source_id, source_key)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
 COALESCE($12::date, CURRENT_DATE), $13, $14, $15, $16)
 ON CONFLICT (tenant_id, source_type, source_id, source_key)
 WHERE source_type IS NOT NULL
 DO NOTHING
 RETURNING *`,
    [
      tenantId, account, voucherNo, type, value, method,
      partyType, partyId, partyName, reference, description,
      txnDate, userId, sourceType, sourceId, sourceKey,
    ]
  );

  // سبق ترحيل نفس المصدر — لا نُحدّث الرصيد مرة أخرى
  if (rows.length === 0) return null;

  console.log(
    ` treasury: ${type} ${value} ${accRows[0].name} (source=${sourceType || '-'})`
  );

  // 4) تحديث الرصيد
  await client.query(
    `UPDATE public.treasury_accounts
 SET current_balance = current_balance + $3
 WHERE id = $1 AND tenant_id = $2`,
    [account, tenantId, type === 'receipt' ? value : -value]
  );

  const { rows: balRows } = await client.query(
    `SELECT current_balance FROM public.treasury_accounts
 WHERE id = $1 AND tenant_id = $2`,
    [account, tenantId]
  );
  console.log(
    ` treasury balance: ${accRows[0].name} = ${balRows[0]?.current_balance}`
  );

  return rows[0];
}

/**
 * عكس كل حركات مصدر معيّن (إلغاء/حذف فاتورة أو مصروف)
 * Idempotent: كل عكس له source_key مشتق، فلا يتكرر.
 */
async function reverseTreasuryForSource(client, {
  tenantId,
  userId = null,
  sourceType,
  sourceId,
  reason = 'عكس حركة',
}) {
  if (!tenantId || !sourceType || !sourceId) return 0;

  const { rows } = await client.query(
    `SELECT * FROM public.treasury_transactions
 WHERE tenant_id = $1 AND source_type = $2 AND source_id = $3
 AND status = 'posted'
 AND COALESCE(source_key, '') NOT LIKE '%_rev'
 FOR UPDATE`,
    [tenantId, sourceType, sourceId]
  );

  let reversed = 0;
  for (const tx of rows) {
    const key = `${tx.source_key || 'main'}_rev`;
    const opposite = tx.type === 'receipt' ? 'payment' : 'receipt';
    const { rows: ins } = await client.query(
      `INSERT INTO public.treasury_transactions
 (tenant_id, account_id, voucher_no, type, amount, method,
 party_type, party_id, party_name, reference, description,
 txn_date, created_by, source_type, source_id, source_key)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
 CURRENT_DATE, $12, $13, $14, $15)
 ON CONFLICT (tenant_id, source_type, source_id, source_key)
 WHERE source_type IS NOT NULL
 DO NOTHING
 RETURNING *`,
      [
        tenantId,
        tx.account_id,
        await nextVoucherNo(client, tenantId, opposite),
        opposite,
        tx.amount,
        tx.method,
        tx.party_type,
        tx.party_id,
        tx.party_name,
        `${tx.reference || ''}-REV`,
        reason,
        userId,
        sourceType,
        sourceId,
        key,
      ]
    );
    if (ins.length === 0) continue;

    const delta = opposite === 'receipt' ? Number(tx.amount) : -Number(tx.amount);
    await client.query(
      `UPDATE public.treasury_accounts
 SET current_balance = current_balance + $3
 WHERE id = $1 AND tenant_id = $2`,
      [tx.account_id, tenantId, delta]
    );
    reversed += 1;
  }
  return reversed;
}

/**
 * تسوية مصدر إلى مبلغ مستهدف (تعديل المدفوع)
 * يحسب صافي الحركات المسجّلة ويُرحّل الفرق فقط — idempotent عمليًا.
 */
async function syncTreasuryToAmount(client, {
  tenantId,
  userId = null,
  sourceType,
  sourceId,
  baseType = 'receipt',
  targetAmount = 0,
  partyType = 'other',
  partyId = null,
  partyName = null,
  reference = null,
  description = null,
  txnDate = null,
}) {
  if (!tenantId || !sourceType || !sourceId) return null;
  const target = Number(targetAmount) || 0;

  const { rows } = await client.query(
    `SELECT type, amount, method FROM public.treasury_transactions
 WHERE tenant_id = $1 AND source_type = $2 AND source_id = $3
 AND status = 'posted'`,
    [tenantId, sourceType, sourceId]
  );

  const net = rows.reduce(
    (sum, tx) => sum + (tx.type === baseType ? Number(tx.amount) : -Number(tx.amount)),
    0
  );
  const diff = target - net;
  if (Math.abs(diff) < 0.001) return null;

  return postTreasuryEntry(client, {
    tenantId,
    userId,
    type: diff > 0 ? baseType : baseType === 'receipt' ? 'payment' : 'receipt',
    amount: Math.abs(diff),
    method: rows[0]?.method || 'cash',
    partyType,
    partyId,
    partyName,
    reference,
    description:
      description || `تسوية${sourceType}— فرق${Math.abs(diff).toFixed(2)}`,
    txnDate,
    sourceType,
    sourceId,
    sourceKey: `sync-${crypto.randomUUID()}`,
  });
}

module.exports = { postTreasuryEntry, reverseTreasuryForSource, syncTreasuryToAmount, nextVoucherNo };
