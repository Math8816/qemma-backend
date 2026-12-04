// ═══════════════════════════════════════════════
//  scripts/provision-db-role.js
//  يفعّل دخول دور التطبيق qemma_app ويضبط كلمة مروره
//
//  محليًا:
//    $env:APP_DB_PASSWORD="..." ; node scripts/provision-db-role.js
//  على القاعدة المنشورة:
//    DATABASE_URL="postgres://..." APP_DB_PASSWORD="..." node scripts/provision-db-role.js
// ═══════════════════════════════════════════════

require('dotenv').config();

const { Client } = require('pg');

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

(async () => {
  const password = process.env.APP_DB_PASSWORD;

  if (!password || password.length < 16) {
    console.error('❌ APP_DB_PASSWORD مطلوب بطول 16 حرفًا على الأقل');
    process.exitCode = 1;
    return;
  }

  const client = new Client(buildConfig());

  try {
    await client.connect();

    const exists = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app'"
    );

    if (exists.rows.length === 0) {
      console.error('❌ الدور qemma_app غير موجود — شغّل npm run migrate أولاً');
      process.exitCode = 1;
      return;
    }

    const escaped = password.replace(/'/g, "''");
    await client.query(`ALTER ROLE qemma_app WITH LOGIN PASSWORD '${escaped}'`);

    const role = await client.query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin
       FROM pg_roles WHERE rolname = 'qemma_app'`
    );

    console.log('✅ تم ضبط دور التطبيق:');
    console.log(JSON.stringify(role.rows[0]));

    console.log('\nأضف إلى متغيرات البيئة:');
    console.log('DB_APP_USER=qemma_app');
    console.log('DB_APP_PASSWORD=<القيمة التي استخدمتها>');
  } catch (err) {
    console.error('❌ فشل ضبط الدور:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
})();
