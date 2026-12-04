// ═══════════════════════════════════════════════
//  tests/errors.test.js
//  اختبارات غلاف الأخطاء
// ═══════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const {
  buildSafeErrorBody,
  looksInternal,
  SAFE_MESSAGE,
} = require('../src/utils/errorSanitizer');

test('رسالة SQL تُستبدل برسالة عامة', () => {
  const body = buildSafeErrorBody(
    { ok: false, error: 'relation "users" does not exist' },
    500,
    'req-1'
  );
  assert.strictEqual(body.error, 'internal_server_error');
  assert.strictEqual(body.message, SAFE_MESSAGE);
  assert.strictEqual(body.request_id, 'req-1');
});

test('أكواد 5xx الآمنة تبقى كما هي', () => {
  const body = buildSafeErrorBody({ ok: false, error: 'database_unavailable' }, 503, 'req-2');
  assert.strictEqual(body.error, 'database_unavailable');
});

test('request_id يُضاف دائمًا', () => {
  const body = buildSafeErrorBody({}, 500, 'abc');
  assert.strictEqual(body.request_id, 'abc');
});

test('looksInternal يكتشف أخطاء قاعدة البيانات', () => {
  assert.ok(looksInternal('duplicate key value violates unique constraint "users_email_key"'));
  assert.ok(looksInternal('invalid input syntax for type integer: "abc"'));
  assert.ok(looksInternal('column "foo" does not exist'));
  assert.ok(looksInternal('ECONNREFUSED 127.0.0.1:5432'));
});

test('looksInternal لا يعتبر الرسائل التجارية داخلية', () => {
  assert.strictEqual(looksInternal('المبلغ المدفوع أكبر من إجمالي الفاتورة'), false);
  assert.strictEqual(looksInternal('Invalid login credentials'), false);
  assert.strictEqual(looksInternal(''), false);
});
