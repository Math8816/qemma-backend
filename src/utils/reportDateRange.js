// ═══════════════════════════════════════════════
//  src/utils/reportDateRange.js
//  Inclusive date ranges for report endpoints.
//  - Avoids UTC/local off-by-one errors: callers send YYYY-MM-DD.
//  - Builds the immediately preceding range of equal length.
// ═══════════════════════════════════════════════

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;

function parseDateOnly(value) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!DATE_ONLY_RE.test(raw)) return null;

  const date = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;

  // Reject normalized calendar dates such as 2026-02-30.
  return date.toISOString().slice(0, 10) === raw ? date : null;
}

function toDateOnly(date) {
  return date.toISOString().slice(0, 10);
}

function addUtcDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function inclusiveDays(start, end) {
  return Math.floor((end.getTime() - start.getTime()) / MS_PER_DAY) + 1;
}

/**
 * Resolve query params into current + previous equal-length ranges.
 *
 * Accepted modes:
 * 1) start_date & end_date (both required), YYYY-MM-DD
 * 2) days (1..365), ending today in UTC
 *
 * @param {object} query
 * @param {Date} [now] - injectable clock for deterministic tests
 * @returns {{startDate:string,endDate:string,previousStartDate:string,previousEndDate:string,days:number}|null}
 */
function resolveReportRange(query = {}, now = new Date()) {
  const hasStart = query.start_date !== undefined && query.start_date !== null;
  const hasEnd = query.end_date !== undefined && query.end_date !== null;

  let start;
  let end;

  if (hasStart || hasEnd) {
    if (!hasStart || !hasEnd) return null;
    start = parseDateOnly(query.start_date);
    end = parseDateOnly(query.end_date);
    if (!start || !end) return null;
  } else {
    const parsedDays = parseInt(query.days, 10);
    const days = Number.isFinite(parsedDays)
      ? Math.min(365, Math.max(1, parsedDays))
      : 30;

    // Treat "today" as a UTC calendar date so the query is stable.
    end = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
    start = addUtcDays(end, -(days - 1));
  }

  if (start.getTime() > end.getTime()) return null;

  const days = inclusiveDays(start, end);
  if (days > MAX_RANGE_DAYS) return null;

  const previousEnd = addUtcDays(start, -1);
  const previousStart = addUtcDays(previousEnd, -(days - 1));

  return {
    startDate: toDateOnly(start),
    endDate: toDateOnly(end),
    previousStartDate: toDateOnly(previousStart),
    previousEndDate: toDateOnly(previousEnd),
    days,
  };
}

module.exports = {
  resolveReportRange,
  parseDateOnly,
  toDateOnly,
  MAX_RANGE_DAYS,
};
