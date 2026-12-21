// ═══════════════════════════════════════════════
//  tests/report-range.test.js
//  Pure tests for inclusive report ranges + previous-period math.
// ═══════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const {
  resolveReportRange,
  parseDateOnly,
  MAX_RANGE_DAYS,
} = require('../src/utils/reportDateRange');

const fixedNow = new Date('2026-12-21T09:00:00.000Z');

test('explicit date range includes both endpoints and builds equal previous range', () => {
  const range = resolveReportRange(
    { start_date: '2026-12-01', end_date: '2026-12-30' },
    fixedNow
  );

  assert.ok(range);
  assert.strictEqual(range.days, 30);
  assert.strictEqual(range.startDate, '2026-12-01');
  assert.strictEqual(range.endDate, '2026-12-30');
  assert.strictEqual(range.previousStartDate, '2026-11-01');
  assert.strictEqual(range.previousEndDate, '2026-11-30');
});

test('days fallback ends today (UTC) and is inclusive', () => {
  const range = resolveReportRange({ days: 7 }, fixedNow);

  assert.ok(range);
  assert.strictEqual(range.startDate, '2026-12-15');
  assert.strictEqual(range.endDate, '2026-12-21');
  assert.strictEqual(range.previousStartDate, '2026-12-08');
  assert.strictEqual(range.previousEndDate, '2026-12-14');
});

test('default range is 30 days', () => {
  const range = resolveReportRange({}, fixedNow);
  assert.ok(range);
  assert.strictEqual(range.days, 30);
  assert.strictEqual(range.endDate, '2026-12-21');
});

test('rejects missing half, invalid calendar dates, reversed range and excessive span', () => {
  assert.strictEqual(resolveReportRange({ start_date: '2026-12-01' }, fixedNow), null);
  assert.strictEqual(resolveReportRange({ end_date: '2026-12-01' }, fixedNow), null);
  assert.strictEqual(
    resolveReportRange({ start_date: '2026-02-30', end_date: '2026-03-01' }, fixedNow),
    null
  );
  assert.strictEqual(
    resolveReportRange({ start_date: '2026-12-02', end_date: '2026-12-01' }, fixedNow),
    null
  );
  assert.strictEqual(
    resolveReportRange({ start_date: '2025-01-01', end_date: '2026-01-02' }, fixedNow),
    null
  );
  assert.strictEqual(MAX_RANGE_DAYS, 366);
  assert.strictEqual(parseDateOnly('2026-12-21').toISOString().slice(0, 10), '2026-12-21');
});

test('one-day range previous period is the day before', () => {
  const range = resolveReportRange(
    { start_date: '2026-12-21', end_date: '2026-12-21' },
    fixedNow
  );

  assert.ok(range);
  assert.strictEqual(range.days, 1);
  assert.strictEqual(range.previousStartDate, '2026-12-20');
  assert.strictEqual(range.previousEndDate, '2026-12-20');
});
