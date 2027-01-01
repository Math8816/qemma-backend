// ═══════════════════════════════════════════════
//  tests/inventory.test.js
//  اختبارات منطق المخزون (نقي + عميل وهمي)
// ═══════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const {
  computeMovement,
  getStockAlert,
} = require('../src/services/inventory/movementMath');

const { recordMovement } = require('../src/services/inventorySync');
const { setCurrencyDecimals } = require('../src/utils/money');

// اختبارات المخزون هنا تفترض دقة الكميات ثلاثية الخانات (OMR)
setCurrencyDecimals(3);

// ─── عميل قاعدة بيانات وهمي لاختبار recordMovement ───
function makeClient({ balance = 0, minQuantity = 0, factor = 1 } = {}) {
  const calls = [];

  return {
    calls,
    async query(sql, params = []) {
      const text = String(sql);

      if (text.includes('SELECT name FROM units')) {
        return { rows: [{ name: 'قطعة' }] };
      }
      if (text.includes('SELECT id FROM units') && text.includes('is_base')) {
        return { rows: [{ id: 'base-unit' }] };
      }
      if (text.includes('SELECT unit_id FROM product_units') && text.includes('is_base = true')) {
        return { rows: [{ unit_id: 'base-unit' }] };
      }
      if (text.includes('COALESCE(pu.conversion_factor') && text.includes('LIMIT 1')) {
        return { rows: [{ factor }] };
      }
      if (text.includes('SUM(COALESCE(base_quantity')) {
        return { rows: [{ balance: String(balance) }] };
      }
      if (text.includes('SELECT pu.unit_id')) {
        return { rows: [{ unit_id: 'base-unit', factor }] };
      }
      if (text.includes('INSERT INTO inventory_log')) {
        calls.push({ type: 'log', params });
        return { rows: [] };
      }
      if (text.includes('INSERT INTO stock')) {
        calls.push({ type: 'stock', params });
        return { rows: [] };
      }
      if (text.includes('INSERT INTO product_units')) {
        calls.push({ type: 'puInsert', params });
        return { rows: [] };
      }
      if (text.includes('UPDATE product_units')) {
        calls.push({ type: 'units', params });
        return { rows: [] };
      }
      if (text.includes('UPDATE stock')) {
        calls.push({ type: 'stockUpdate', params });
        return { rows: [] };
      }
      if (text.includes('SELECT min_quantity')) {
        return { rows: [{ min_quantity: minQuantity }] };
      }

      calls.push({ type: 'other', sql: text });
      return { rows: [] };
    },
  };
}

test('بيع بكمية كافية يخفض الرصيد', () => {
  const m = computeMovement({ previousQty: 10, changeAmount: -3, entryType: 'sale' });
  assert.strictEqual(m.previousQty, 10);
  assert.strictEqual(m.newQty, 7);
});

test('بيع بكمية غير كافية يُرفض بكود insufficient_stock', () => {
  assert.throws(
    () => computeMovement({ previousQty: 2, changeAmount: -5, entryType: 'sale' }),
    (err) => {
      assert.strictEqual(err.statusCode, 409);
      assert.strictEqual(err.code, 'insufficient_stock');
      assert.strictEqual(err.details[0].available, 2);
      assert.strictEqual(err.details[0].requested, 5);
      return true;
    }
  );
});

test('allowNegative يسمح بالبيع بالسالب', () => {
  const m = computeMovement({
    previousQty: 1,
    changeAmount: -5,
    entryType: 'sale',
    allowNegative: true,
  });
  assert.strictEqual(m.newQty, -4);
});

test('أي حركة سالبة تُمنع عند تعطيل السالب (وليس البيع فقط)', () => {
  for (const entryType of ['sale', 'purchase_return', 'adjustment', 'stock_return']) {
    assert.throws(
      () => computeMovement({ previousQty: 2, changeAmount: -5, entryType }),
      (err) => err.code === 'insufficient_stock' && err.statusCode === 409,
      `يجب رفض ${entryType}`
    );
  }
});

test('الشراء الموجب يمر', () => {
  const m = computeMovement({ previousQty: 2, changeAmount: 5, entryType: 'purchase' });
  assert.strictEqual(m.newQty, 7);
});

test('دقة كسور الكميات (3 خانات)', () => {
  const m = computeMovement({
    previousQty: 1.005,
    changeAmount: -0.002,
    entryType: 'sale',
  });
  assert.strictEqual(m.newQty, 1.003);
});

test('حركة بكمية غير رقمية تُرفض', () => {
  assert.throws(
    () => computeMovement({ previousQty: 1, changeAmount: 'abc', entryType: 'sale' }),
    (err) => err.code === 'invalid_movement'
  );
});

test('تنبيه نفاد المخزون', () => {
  assert.strictEqual(
    getStockAlert({ previousQty: 5, newQty: 0, minQuantity: 3, changeAmount: -5 }),
    'out'
  );
});

test('تنبيه المخزون المنخفض عند عبور الحد', () => {
  assert.strictEqual(
    getStockAlert({ previousQty: 10, newQty: 4, minQuantity: 5, changeAmount: -6 }),
    'low'
  );
});

test('لا تنبيه للحركات الموجبة أو بلا حد أدنى', () => {
  assert.strictEqual(
    getStockAlert({ previousQty: 1, newQty: 6, minQuantity: 5, changeAmount: 5 }),
    null
  );
  assert.strictEqual(
    getStockAlert({ previousQty: 1, newQty: 0, minQuantity: 0, changeAmount: -1 }),
    null
  );
});

test('لا تنبيه إن كان أعلى من الحد أصلًا', () => {
  assert.strictEqual(
    getStockAlert({ previousQty: 4, newQty: 3, minQuantity: 1, changeAmount: -1 }),
    null
  );
});

// ═══════════════════════════════════════════════
//  recordMovement مع عميل وهمي (يحاكي SQL)
// ═══════════════════════════════════════════════
test('recordMovement يسجّل الحركة ويُزامن stock و product_units', async () => {
  const client = makeClient({ balance: 10, minQuantity: 0 });

  const result = await recordMovement(client, {
    tenantId: 't1',
    productId: 'p1',
    productName: 'منتج',
    unitId: 'u1',
    unitName: 'قطعة',
    changeAmount: -3,
    entryType: 'sale',
    unitCost: 2.5,
    createdBy: 'user1',
    date: '2026-01-01',
  });

  assert.strictEqual(result.previousQty, 10);
  assert.strictEqual(result.newQty, 7);

  const log = client.calls.find((c) => c.type === 'log');
  assert.ok(log);
  // [tenant, org, product, name, unit, unitName, change, prev, new, type, reason, refId, refNo, unitCost, baseUnitCost, totalValue, ...]
  assert.strictEqual(log.params[6], -3);
  assert.strictEqual(log.params[7], 10);
  assert.strictEqual(log.params[8], 7);
  assert.strictEqual(log.params[14], 2.5); // base unit cost
  assert.strictEqual(log.params[15], -7.5); // change × unitCost

  const stock = client.calls.find((c) => c.type === 'stock');
  assert.strictEqual(stock.params[4], 7);

  const units = client.calls.find((c) => c.type === 'units');
  assert.strictEqual(units.params[0], 7);
});

test('recordMovement يرفض البيع بلا رصيد ولا يكتب حركة', async () => {
  const client = makeClient({ balance: 2 });

  await assert.rejects(
    recordMovement(client, {
      tenantId: 't1',
      productId: 'p1',
      productName: 'منتج',
      unitId: 'u1',
      unitName: 'قطعة',
      changeAmount: -5,
      entryType: 'sale',
    }),
    (err) => err.code === 'insufficient_stock'
  );

  assert.strictEqual(client.calls.filter((c) => c.type === 'log').length, 0);
  assert.strictEqual(client.calls.filter((c) => c.type === 'stock').length, 0);
});

test('recordMovement للشراء يزيد الرصيد', async () => {
  const client = makeClient({ balance: 10 });

  const result = await recordMovement(client, {
    tenantId: 't1',
    productId: 'p1',
    productName: 'منتج',
    unitId: 'u1',
    unitName: 'قطعة',
    changeAmount: 5,
    entryType: 'purchase',
    unitCost: 1,
    date: '2026-01-01',
  });

  assert.strictEqual(result.newQty, 15);
  const log = client.calls.find((c) => c.type === 'log');
  assert.strictEqual(log.params[9], 'purchase');
  assert.strictEqual(log.params[8], 15);
});
