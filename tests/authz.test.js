// ═══════════════════════════════════════════════
//  tests/authz.test.js
//  اختبارات هرمية الأدوار (بدون قاعدة بيانات)
// ═══════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const {
  assertCanCreateUser,
  assertCanMutateUser,
  assertCanDeleteUser,
  roleRank,
} = require('../src/middleware/authz');

const developer = { sub: 'dev', role: 'developer' };
const owner = { sub: 'owner', role: 'owner', organization_id: 'org-1' };
const orgAdmin = { sub: 'oa', role: 'org_admin', organization_id: 'org-1' };
const storeAdmin = { sub: 'sa', role: 'store_admin', tenant_id: 't-1' };
const employee = { sub: 'emp', role: 'employee', tenant_id: 't-1' };

const employeeRow = { id: 'emp', role: 'employee', tenant_id: 't-1', organization_id: 'org-1' };
const ownerRow = { id: 'owner', role: 'owner', tenant_id: null, organization_id: 'org-1' };

test('ترتيب الأدوار صحيح', () => {
  assert.ok(roleRank('developer') > roleRank('owner'));
  assert.ok(roleRank('owner') > roleRank('org_admin'));
  assert.ok(roleRank('store_admin') > roleRank('employee'));
  assert.strictEqual(roleRank('unknown'), 0);
});

test('developer يستطيع إنشاء أي دور', () => {
  assert.strictEqual(
    assertCanCreateUser(developer, { role: 'owner', organization_id: 'x' }),
    null
  );
});

test('owner لا يستطيع إنشاء developer', () => {
  const res = assertCanCreateUser(owner, { role: 'developer', organization_id: 'org-1' });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.error, 'forbidden_role');
});

test('store_admin لا يستطيع إنشاء مستخدم خارج فرعه', () => {
  const res = assertCanCreateUser(storeAdmin, { role: 'employee', tenant_id: 't-2' });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.error, 'forbidden_scope');
});

test('store_admin يستطيع إنشاء موظف في فرعه', () => {
  assert.strictEqual(
    assertCanCreateUser(storeAdmin, { role: 'employee', tenant_id: 't-1' }),
    null
  );
});

test('الموظف لا يستطيع ترقية نفسه', () => {
  const res = assertCanMutateUser(employee, employeeRow, { role: 'developer' });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.error, 'forbidden_self_escalation');
});

test('الموظف يستطيع تحديث بياناته العادية', () => {
  assert.strictEqual(assertCanMutateUser(employee, employeeRow, {}), null);
});

test('الموظف لا يستطيع تعديل زميل بنفس الدور', () => {
  const peer = { ...employeeRow, id: 'emp2' };
  const res = assertCanMutateUser(employee, peer, {});
  assert.strictEqual(res.status, 403);
});

test('owner لا يستطيع منح developer', () => {
  const res = assertCanMutateUser(owner, employeeRow, { role: 'developer' });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.error, 'forbidden_role');
});

test('owner يستطيع ترقية موظف داخل مؤسسته', () => {
  assert.strictEqual(
    assertCanMutateUser(owner, employeeRow, { role: 'store_manager' }),
    null
  );
});

test('org_admin لا يستطيع تعديل owner', () => {
  const res = assertCanMutateUser(orgAdmin, ownerRow, { role: 'store_admin' });
  assert.strictEqual(res.status, 403);
});

test('الموظف لا يستطيع حذف مديره أو نفسه', () => {
  assert.strictEqual(assertCanDeleteUser(employee, ownerRow).status, 403);
  assert.strictEqual(assertCanDeleteUser(employee, employeeRow).status, 400);
});

test('owner يستطيع حذف موظف في مؤسسته', () => {
  assert.strictEqual(assertCanDeleteUser(owner, employeeRow), null);
});
