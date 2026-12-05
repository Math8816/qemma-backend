// ═══════════════════════════════════════════════
//  tests/accounting.test.js
//  اختبارات المنطق المحاسبي النقي
// ═══════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const {
  computeBalance,
  findLockingPeriod,
} = require('../src/services/accounting/ledgerMath');

test('رصيد العميل = مدين - دائن', () => {
  assert.strictEqual(computeBalance('customer', 100, 30), 70);
  assert.strictEqual(computeBalance('customer', 30, 100), -70);
});

test('رصيد المورد = دائن - مدين', () => {
  assert.strictEqual(computeBalance('supplier', 30, 100), 70);
  assert.strictEqual(computeBalance('supplier', 100, 30), -70);
});

test('الحسابات الأخرى = مدين - دائن', () => {
  assert.strictEqual(computeBalance('cash', 50, 20), 30);
});

test('قيم فارغة أو غير رقمية تُعامل كصفر', () => {
  assert.strictEqual(computeBalance('customer', null, undefined), 0);
  assert.strictEqual(computeBalance('customer', 'abc', 10), -10);
});

test('دقة 3 خانات عشرية في الأرصدة', () => {
  assert.strictEqual(computeBalance('customer', 0.1, 0.2), -0.1);
  assert.strictEqual(computeBalance('customer', 100.555, 0.005), 100.55);
});

test('فترة مقفلة تشمل التاريخ', () => {
  const periods = [
    { period_start: '2026-01-01', period_end: '2026-01-31', status: 'closed' },
  ];
  const found = findLockingPeriod(periods, '2026-01-15');
  assert.ok(found);
  assert.strictEqual(found.status, 'closed');
});

test('فترة مفتوحة لا تقفل', () => {
  const periods = [
    { period_start: '2026-01-01', period_end: '2026-01-31', status: 'open' },
  ];
  assert.strictEqual(findLockingPeriod(periods, '2026-01-15'), null);
});

test('تاريخ خارج الفترات لا يُقفل', () => {
  const periods = [
    { period_start: '2026-01-01', period_end: '2026-01-31', status: 'locked' },
  ];
  assert.strictEqual(findLockingPeriod(periods, '2026-02-15'), null);
});

test('تواريخ غير صالحة لا تُقفل', () => {
  assert.strictEqual(findLockingPeriod([], '2026-01-01'), null);
  assert.strictEqual(
    findLockingPeriod(
      [{ period_start: 'غير صالح', period_end: '2026-01-31', status: 'closed' }],
      '2026-01-15'
    ),
    null
  );
  assert.strictEqual(findLockingPeriod(null, '2026-01-15'), null);
});
