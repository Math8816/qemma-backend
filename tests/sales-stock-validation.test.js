// Unit tests for sales-invoice stock validation across base and non-base units.
const test = require('node:test');
const assert = require('node:assert');

const salesInvoices = require('../src/routes/salesInvoices');
const { prepareItems } = salesInvoices._test;

const PRODUCT = '11111111-1111-4111-8111-111111111111';
const BASE_UNIT = '22222222-2222-4222-8222-222222222222';
const BOX_UNIT = '33333333-3333-4333-8333-333333333333';

function makeMeta(baseStock, { baseFactor = 1, boxFactor = 24 } = {}) {
  return new Map([
    [`${PRODUCT}::${BASE_UNIT}`, {
      exists: true, unit_name: 'قطعة', retail_price: 5, wholesale_price: 4,
      cost: 2, base_stock: baseStock, factor: baseFactor,
    }],
    [`${PRODUCT}::${BOX_UNIT}`, {
      exists: true, unit_name: 'علبة', retail_price: 100, wholesale_price: 90,
      cost: 40, base_stock: baseStock, factor: boxFactor,
    }],
  ]);
}

function item(unitId, quantity) {
  return { product_id: PRODUCT, unit_id: unitId, quantity };
}

test('بيع علبة = 24 قطعة يمر عندما رصيد الأساس 48', () => {
  const items = prepareItems([item(BOX_UNIT, 1)], makeMeta(48));
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].quantity, 1);
});

test('بيع علبة واحدة يمر عندما رصيد الأساس 24 بالضبط', () => {
  const items = prepareItems([item(BOX_UNIT, 1)], makeMeta(24));
  assert.strictEqual(items[0].unit_id, BOX_UNIT);
});

test('بيع علبة يرفض عندما رصيد الأساس أقل من 24', () => {
  assert.throws(
    () => prepareItems([item(BOX_UNIT, 1)], makeMeta(23)),
    (err) => {
      assert.strictEqual(err.statusCode, 409);
      assert.strictEqual(err.code, 'insufficient_stock');
      assert.strictEqual(err.details[0].available, 0);
      assert.strictEqual(err.details[0].available_base, 23);
      assert.strictEqual(err.details[0].requested_base, 24);
      return true;
    }
  );
});

test('بيع 3 علب يرفض عندما رصيد الأساس 48', () => {
  assert.throws(
    () => prepareItems([item(BOX_UNIT, 3)], makeMeta(48)),
    (err) => err.code === 'insufficient_stock' && err.details[0].available === 2
  );
});

test('بيع قطعة عادية يعمل برصيد الأساس', () => {
  const items = prepareItems([item(BASE_UNIT, 48)], makeMeta(48));
  assert.strictEqual(items[0].quantity, 48);
});

test('بيع القطع لا يتجاوز رصيد الأساس', () => {
  assert.throws(
    () => prepareItems([item(BASE_UNIT, 49)], makeMeta(48)),
    (err) => err.code === 'insufficient_stock'
  );
});

test('التحقق يجمع احتياج نفس المنتج عبر الوحدات المختلفة', () => {
  // 1 box (24) + 1 piece (1) = 25 > 24
  assert.throws(
    () => prepareItems([item(BOX_UNIT, 1), item(BASE_UNIT, 1)], makeMeta(24)),
    (err) => {
      assert.strictEqual(err.code, 'insufficient_stock');
      assert.strictEqual(err.details[0].requested_base, 25);
      return true;
    }
  );

  // 1 box (24) + 24 pieces = 48 => exactly enough
  const okItems = prepareItems([item(BOX_UNIT, 1), item(BASE_UNIT, 24)], makeMeta(48));
  assert.strictEqual(okItems.length, 2);
});
