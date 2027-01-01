// ═══════════════════════════════════════════════════════════
//  src/services/ledgerReversal.js
//  Immutable-ledger reversal helper. Instead of deleting posted
//  ledger rows, it inserts opposite rows tied to the original entry.
// ═══════════════════════════════════════════════════════════

const { assertPeriodOpen } = require('./accountingPeriodLock');

async function reverseLedgerEntriesForAccount(client, {
  tenantId,
  accountId,
  accountType,
  referenceId,
  reason = 'عكس قيد',
}) {
  if (!tenantId || !accountId || !accountType || !referenceId) return 0;

  const rowsResult = await client.query(
    `SELECT e.*
       FROM ledger_entries e
      WHERE e.tenant_id = $1
        AND e.reference_id = $2
        AND e.account_id = $3
        AND e.account_type = $4
        AND COALESCE((e.metadata ->> 'reversal')::boolean, false) = false
        AND NOT EXISTS (
          SELECT 1
            FROM ledger_entries r
           WHERE r.tenant_id = e.tenant_id
             AND r.metadata ->> 'reversal_of' = e.id::text
        )
      FOR UPDATE`,
    [tenantId, referenceId, accountId, accountType]
  );

  let reversed = 0;
  for (const row of rowsResult.rows) {
    if (row.is_locked) {
      const err = new Error('لا يمكن عكس قيد محاسبي مقفل — الفترة مغلقة');
      err.statusCode = 409;
      err.code = 'LOCKED_PERIOD';
      throw err;
    }
    await assertPeriodOpen(client, tenantId, row.entry_date);

    const type = row.entry_type;
    const metadata = {
      ...(row.metadata || {}),
      reversal: true,
      reversal_of: row.id,
      reversal_reason: reason,
    };

    await client.query(
      `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type, account_category,
  entry_type, reference_id, reference_number,
  debit, credit, description, entry_date, metadata,
  tax_amount, tax_rate, subtotal)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        row.tenant_id,
        row.organization_id,
        row.account_id,
        row.account_type,
        row.account_category || null,
        type,
        row.reference_id,
        row.reference_number,
        Number(row.credit) || 0,
        Number(row.debit) || 0,
        `عكس ${reason}: ${row.description || ''}`.trim(),
        row.entry_date,
        JSON.stringify(metadata),
        -(Number(row.tax_amount) || 0),
        Number(row.tax_rate) || 0,
        -(Number(row.subtotal) || 0),
      ]
    );
    reversed += 1;
  }

  return reversed;
}

module.exports = { reverseLedgerEntriesForAccount };
