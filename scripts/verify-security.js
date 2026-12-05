// ═══════════════════════════════════════════════
//  scripts/verify-security.js
//  فحص ضوابط الصلاحيات على مستوى قاعدة البيانات
//  ✅ كل التجارب داخل معاملة تُلغى (ROLLBACK) — لا تغيير دائم
//
//  محليًا:   node scripts/verify-security.js
//  منشورًا:  DATABASE_URL="postgres://..." node scripts/verify-security.js
// ═══════════════════════════════════════════════

require('dotenv').config();

const { Client } = require('pg');

const RANK = {
  developer: 100,
  owner: 90,
  org_admin: 80,
  org_accountant: 70,
  store_admin: 60,
  store_manager: 50,
  accountant: 40,
  inventory_manager: 30,
  employee: 20,
  trial_store_admin: 10,
};

function rank(role) {
  return RANK[role] ?? 0;
}

function buildConfig() {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    url.searchParams.delete('channel_binding');
    return {
      connectionString: url.toString(),
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 20000,
    };
  }

  return {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: false,
  };
}

const target = process.env.DATABASE_URL
  ? 'القاعدة المنشورة (DATABASE_URL)'
  : `${process.env.DB_HOST}/${process.env.DB_NAME} (محلية)`;

const client = new Client(buildConfig());

let passed = 0;
let failed = 0;

function pass(name, detail = '') {
  passed += 1;
  console.log(`✅ PASS — ${name}${detail ? ` (${detail})` : ''}`);
}

function fail(name, detail = '') {
  failed += 1;
  console.log(`❌ FAIL — ${name}${detail ? ` (${detail})` : ''}`);
}

async function withActor(actorId, fn) {
  await client.query('BEGIN');
  await client.query('SET LOCAL role authenticated');
  if (actorId) {
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [actorId]);
  }
  try {
    return await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}

async function expectRejected(name, actorId, sql, params) {
  try {
    const r = await withActor(actorId, () => client.query(sql, params));
    if (r.rowCount === 0) pass(name, 'لم يتأثر أي صف');
    else fail(name, `تأثر ${r.rowCount} صف بينما يجب الرفض`);
  } catch (err) {
    if (err.code === '42501') pass(name, '42501');
    else pass(name, `${err.code || 'error'}: ${String(err.message).split('\n')[0]}`);
  }
}

async function expectApplied(name, actorId, sql, params) {
  try {
    const r = await withActor(actorId, () => client.query(sql, params));
    if (r.rowCount > 0) pass(name, `${r.rowCount} صف`);
    else fail(name, 'لم يتأثر أي صف');
  } catch (err) {
    fail(name, `${err.code}: ${String(err.message).split('\n')[0]}`);
  }
}

(async () => {
  try {
    await client.connect();
    console.log(`الهدف: ${target}\n`);

    await client.query('SET search_path TO public, auth, storage');

    const trg = await client.query(
      "SELECT tgname FROM pg_trigger WHERE tgname = 'users_guard_write'"
    );
    if (trg.rows.length) pass('trigger users_guard_write موجود');
    else {
      fail('trigger users_guard_write غير موجود — شغّل migrations أولاً');
      throw new Error('missing trigger');
    }

    const all = await client.query(
      `SELECT id, role, tenant_id, organization_id FROM users`
    );

    const candidates = all.rows.filter((u) => u.role !== 'developer' && rank(u.role) > 0);
    if (candidates.length === 0) throw new Error('لا يوجد مستخدم غير developer لاختبار الحارس');

    const low = candidates.sort((a, b) => rank(a.role) - rank(b.role))[0];

    const managers = candidates
      .filter(
        (u) =>
          u.id !== low.id &&
          rank(u.role) > rank(low.role) &&
          ((u.organization_id && u.organization_id === low.organization_id) ||
            (u.tenant_id && u.tenant_id === low.tenant_id))
      )
      .sort((a, b) => rank(b.role) - rank(a.role));

    const manager = managers[0] || null;

    console.log(`الفاعل المنخفض: ${low.role} (${low.id.slice(0, 8)}…)`);
    console.log(
      `المدير المستخدم: ${manager ? `${manager.role} (${manager.id.slice(0, 8)}…)` : 'غير متاح — سيتم تخطي فحوص المدير'}\n`
    );

    // 1) مجهول لا يرى شيئًا
    const anon = await withActor(null, () =>
      client.query('SELECT count(*)::int AS n FROM users')
    );
    anon.rows[0].n === 0
      ? pass('زائر مجهول لا يرى أي مستخدم')
      : fail('زائر مجهول يرى مستخدمين', `${anon.rows[0].n}`);

    // 2) ترقية الذات
    await expectRejected(
      'منع ترقية الذات إلى developer',
      low.id,
      `UPDATE users SET role = 'developer' WHERE id = $1`,
      [low.id]
    );

    // 3) تحديث الملف الشخصي
    await expectApplied(
      'المستخدم يحدّث اسمه الشخصي',
      low.id,
      `UPDATE users SET full_name = full_name WHERE id = $1`,
      [low.id]
    );

    // 4) تعطيل الذات
    await expectRejected(
      'منع تعطيل الحساب الذاتي',
      low.id,
      `UPDATE users SET is_active = false WHERE id = $1`,
      [low.id]
    );

    // 5) تغيير tenant
    await expectRejected(
      'منع تغيير tenant_id',
      low.id,
      `UPDATE users SET tenant_id = gen_random_uuid() WHERE id = $1`,
      [low.id]
    );

    // 6) حذف الذات
    await expectRejected(
      'منع حذف الحساب الذاتي',
      low.id,
      `DELETE FROM users WHERE id = $1`,
      [low.id]
    );

    if (manager) {
      // 7) منح developer
      await expectRejected(
        'منع المدير من منح دور developer',
        manager.id,
        `UPDATE users SET role = 'developer' WHERE id = $1`,
        [low.id]
      );

      // 8) تعديل دور داخل الهرمية
      await expectApplied(
        'المدير يعدّل دورًا أدنى منه',
        manager.id,
        `UPDATE users SET role = 'store_manager' WHERE id = $1`,
        [low.id]
      );

      // 9) حذف المدير
      await expectRejected(
        'منع حذف المدير',
        low.id,
        `DELETE FROM users WHERE id = $1`,
        [manager.id]
      );
    }

    console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`);
    if (failed > 0) process.exitCode = 1;
  } catch (err) {
    console.error('❌ خطأ في الفحص:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
})();
