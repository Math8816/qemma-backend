// ═══════════════════════════════════════════════
//  tests/money.test.js
//  اختبارات الحساب المالي (3 خانات عشرية — ر.ع)
// ═══════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const { computeTotals, money, round, setCurrencyDecimals } = require('../src/utils/money');

// اختبارات هذه الملف لعملة الريال العماني (3 خانات) — لا تعتمد على قيمة البيئة
setCurrencyDecimals(3);

test('التقريب إلى 3 خانات عشرية', () => {
  assert.strictEqual(round(1.0005), 1.001);
  assert.strictEqual(money(2.3456), 2.346);
  assert.strictEqual(money(0.1 + 0.2), 0.3);
});

test('الإجمالي يُحسب من البنود لا من العميل', () => {
  const totals = computeTotals(
    [
      { quantity: 2, price: 10.5 },
      { quantity: 3, price: 1.25 },
    ],
    { discount: 1, tax: 0.5, paid: 5 }
  );

  assert.strictEqual(totals.subtotal, 24.75);
  assert.strictEqual(totals.discount, 1);
  assert.strictEqual(totals.tax, 0.5);
  assert.strictEqual(totals.total, 24.25);
  assert.strictEqual(totals.remaining, 19.25);
});

test('دقة العملة العمانية (3 خانات)', () => {
  const totals = computeTotals([{ quantity: 3, price: 0.333 }]);
  assert.strictEqual(totals.subtotal, 0.999);
  assert.strictEqual(totals.total, 0.999);
});

test('دقة العملة قابلة للضبط حسب الإعدادات (EGP=2)', () => {
  assert.strictEqual(setCurrencyDecimals(2), 2);
  try {
    assert.strictEqual(money(2.3456), 2.35);
  } finally {
    setCurrencyDecimals(3);
  }
});

test('رفض كمية سالبة', () => {
  assert.throws(
    () => computeTotals([{ quantity: -1, price: 10 }]),
    (err) => err.code === 'invalid_item'
  );
});

test('رفض سعر سالب', () => {
  assert.throws(
    () => computeTotals([{ quantity: 1, price: -10 }]),
    (err) => err.code === 'invalid_item'
  );
});

test('رفض خصم أكبر من المجموع', () => {
  assert.throws(
    () => computeTotals([{ quantity: 1, price: 10 }], { discount: 20 }),
    (err) => err.code === 'discount_exceeds_subtotal'
  );
});

test('رفض مدفوع أكبر من الإجمالي', () => {
  assert.throws(
    () => computeTotals([{ quantity: 1, price: 10 }], { paid: 11 }),
    (err) => err.code === 'paid_exceeds_total'
  );
});

test('رفض فاتورة بلا بنود', () => {
  assert.throws(
    () => computeTotals([]),
    (err) => err.code === 'items_required'
  );
});

test('رفض قيم غير رقمية', () => {
  assert.throws(
    () => computeTotals([{ quantity: 'abc', price: 10 }]),
    (err) => err.code === 'invalid_item'
  );
});
