const test = require('node:test');
const assert = require('node:assert');

const { deriveInvoicePercentages } = require('../src/utils/invoicePercent');

test('يحافظ على نسب الضريبة والخصم المحفوظة', () => {
  const result = deriveInvoicePercentages({
    subtotal: 200,
    discount: 20,
    tax: 25.2,
    discount_percent: 10,
    tax_percent: 14,
  });
  assert.deepStrictEqual(result, {
    discount_percent: 10,
    tax_percent: 14,
  });
});

test('يستنتج النسب من المبالغ للفواتير القديمة', () => {
  const result = deriveInvoicePercentages({
    subtotal: 200,
    discount: 20,
    tax: 25.2,
    discount_percent: 0,
    tax_percent: 0,
  });
  assert.deepStrictEqual(result, {
    discount_percent: 10,
    tax_percent: 14,
  });
});

test('يرجع صفرًا عند غياب المبالغ والنسب', () => {
  assert.deepStrictEqual(deriveInvoicePercentages({}), {
    discount_percent: 0,
    tax_percent: 0,
  });
});
