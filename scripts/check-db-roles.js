// ═══════════════════════════════════════════════
//  scripts/check-db-roles.js
//  يتحقق أن دور التطبيق محدود وأن RLS مفعّلة عليه فعلًا
//
//  $env:DB_APP_PASSWORD="..." ; node scripts/check-db-roles.js
// ═══════════════════════════════════════════════

require('dotenv').config();

const { Client } = require('pg');

let pass = 0;
let fail = 0;

const ok = (name, detail = '') => {
  pass += 1;
  console.log(`✅ PASS — ${name}${detail ? ` (${detail})` : ''}`);
};
const bad = (name, detail = '') => {
  fail += 1;
  console.log(`❌ FAIL — ${name}${detail ? ` (${detail})` : ''}`);
};

function adminConfig() {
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

function appConfig() {
  const appUser = process.env.DB_APP_USER || 'qemma_app';
  const appPassword = process.env.DB_APP_PASSWORD;

  if (!appPassword) {
    throw new Error('DB_APP_PASSWORD مطلوب');
  }

  const base = adminConfig();
  if (base.connectionString) {
    const url = new URL(base.connectionString);
    url.username = appUser;
    url.password = appPassword;
    return { ...base, connectionString: url.toString() };
  }

  return { ...base, user: appUser, password: appPassword };
}

(async () => {
  let app;
  let admin;

  try {
    app = new Client(appConfig());
    await app.connect();

    const who = await app.query(
      `SELECT current_user,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_super,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls`
    );

    const row = who.rows[0];
    console.log(`الدور: ${row.current_user}\n`);

    row.current_user === (process.env.DB_APP_USER || 'qemma_app')
      ? ok('الاتصال بدور التطبيق المحدود')
      : bad('دور اتصال غير متوقع', row.current_user);

    row.is_super === false ? ok('ليس superuser') : bad('الدور superuser');
    row.bypass_rls === false ? ok('لا يتجاوز RLS (rolbypassrls=false)') : bad('الدور يتجاوز RLS');

    // ─── RLS مفعّلة: بلا هوية لا يرى شيئًا ───
    await app.query('BEGIN');
    await app.query('SET LOCAL role authenticated');
    const anon = await app.query('SELECT count(*)::int AS n FROM users');
    await app.query('ROLLBACK');

    anon.rows[0].n === 0
      ? ok('بلا هوية: لا يرى أي مستخدم (RLS مفعّلة)')
      : bad('يرى مستخدمين بلا هوية', `${anon.rows[0].n}`);

    // ─── مع هوية صحيحة: يرى نطاقه ───
    admin = new Client(adminConfig());
    await admin.connect();

    const u = await admin.query(
      `SELECT id, tenant_id, organization_id FROM users WHERE tenant_id IS NOT NULL LIMIT 1`
    );

    if (u.rows.length > 0) {
      const user = u.rows[0];

      await app.query('BEGIN');
      await app.query('SET LOCAL role authenticated');
      await app.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [user.id]);
      const scoped = await app.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [user.id]);
      await app.query('ROLLBACK');

      scoped.rows[0].n === 1
        ? ok('مع هوية صحيحة: يرى صفّه')
        : bad('مع هوية صحيحة: لا يرى صفّه');
    } else {
      console.log('⚠️ لا يوجد مستخدم بهوية لاختبار القراءة');
    }

    console.log(`\nالنتيجة: ${pass} ناجح، ${fail} فاشل`);
    if (fail > 0) process.exitCode = 1;
  } catch (err) {
    console.error('❌ خطأ:', err.message);
    process.exitCode = 1;
  } finally {
    await app?.end().catch(() => {});
    await admin?.end().catch(() => {});
  }
})();
