// ═══════════════════════════════════════════════════════════
//  src/services/accountingPeriodLock.js
//  Reusable guard that prevents operational or financial postings
//  into a closed/locked accounting period.
// ═══════════════════════════════════════════════════════════

function periodLockedError(period) {
  const err = new Error(
    `الفترة المحاسبية من ${period.period_start} إلى ${period.period_end} مقفولة`
  );
  err.statusCode = 409;
  err.code = 'LOCKED_PERIOD';
  err.details = {
    period_id: period.id,
    period_start: period.period_start,
    period_end: period.period_end,
    status: period.status,
  };
  return err;
}

async function assertPeriodOpen(client, tenantId, date = null) {
  if (!tenantId) return;
  const result = await client.query(
    `SELECT id, period_start, period_end, status
       FROM accounting_periods
      WHERE tenant_id = $1
        AND COALESCE($2::date, CURRENT_DATE)
            BETWEEN period_start AND period_end
        AND status IN ('closed', 'locked')
      LIMIT 1`,
    [tenantId, date]
  );
  if (result.rows[0]) {
    throw periodLockedError(result.rows[0]);
  }
}

module.exports = { assertPeriodOpen, periodLockedError };
