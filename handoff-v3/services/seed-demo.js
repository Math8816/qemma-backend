// backend-patches/services/seed-demo.js
// ═══════════════════════════════════════════════════════════════════
//  🎬 CLI لزرع بيانات تجريبية في tenant موجود
//  التشغيل:
//    DATABASE_URL=... node services/seed-demo.js --tenant <UUID> --user <UUID>
//    DATABASE_URL=... node services/seed-demo.js --tenant <UUID> --user <UUID> --reset
//  ⚠️ يتطلب اتصال owner (يتجاوز RLS)
// ═══════════════════════════════════════════════════════════════════

const { Client } = require('pg');
const { seedDemoTenant, resetDemoTenant } = require('./demoSeed');

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] || fallback;
}

(async () => {
  const tenantId = arg('tenant');
  const userId = arg('user');
  const reset = process.argv.includes('--reset');

  if (!tenantId || !userId) {
    console.error('❌ الاستخدام: --tenant <UUID> --user <UUID> [--reset]');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error('❌ DATABASE_URL غير مضبوط');
    process.exit(1);
  }

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  await client.connect();
  try {
    await client.query('BEGIN');
    if (reset) {
      const r = await resetDemoTenant(client, { tenantId });
      console.log('🗑️ حُذف المتجر التجريبي:', r.tenantId);
      await client.query('COMMIT');
      return;
    }
    const result = await seedDemoTenant(client, { tenantId, userId });
    await client.query('COMMIT');
    console.log(
      result.seeded
        ? `✅ تم الزرع: ${JSON.stringify(result.counts)}`
        : `ℹ️ مُزرع مسبقًا (${result.reason})`
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ فشل الزرع:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
})();
