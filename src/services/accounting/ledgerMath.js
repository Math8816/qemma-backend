// ═══════════════════════════════════════════════
//  src/services/accounting/ledgerMath.js
//  منطق محاسبي نقي (بلا قاعدة بيانات) — قابل للاختبار
// ═══════════════════════════════════════════════

const { round } = require('../../utils/money');

const LOCKED_STATUSES = new Set(['closed', 'locked']);

/**
 * رصيد الحساب من مجموع المدين والدائن
 * - عميل: مدين - دائن
 * - مورد: دائن - مدين
 * - غير ذلك: مدين - دائن
 */
function computeBalance(accountType, totalDebit, totalCredit) {
  const debit = Number(totalDebit);
  const credit = Number(totalCredit);

  const d = Number.isFinite(debit) ? debit : 0;
  const c = Number.isFinite(credit) ? credit : 0;

  const balance =
    accountType === 'supplier' ? c - d : d - c;

  return round(balance);
}

/**
 * هل التاريخ داخل فترة محاسبية مغلقة/مقفلة؟
 * @param {Array} periods - [{ period_start, period_end, status }]
 * @param {string|Date} date
 * @returns {object|null} الفترة المقفلة أو null
 */
function findLockingPeriod(periods, date) {
  if (!Array.isArray(periods) || periods.length === 0) return null;

  const target = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(target.getTime())) return null;

  for (const period of periods) {
    if (!LOCKED_STATUSES.has(period.status)) continue;

    const start = new Date(period.period_start);
    const end = new Date(period.period_end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;

    if (start <= target && end >= target) return period;
  }

  return null;
}

module.exports = {
  LOCKED_STATUSES,
  computeBalance,
  findLockingPeriod,
};
