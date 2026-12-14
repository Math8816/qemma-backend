// ═══════════════════════════════════════════════
//  scripts/apply-migrations.js
//  تشغيل ملفات migrations بالترتيب — مرة واحدة لكل ملف
//
//  محليًا:  node scripts/apply-migrations.js
//  منشورًا: DATABASE_URL="postgres://..." node scripts/apply-migrations.js
// ═══════════════════════════════════════════════

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

function clientConfig() {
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
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  };
}

(async () => {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    console.log('لا يوجد مجلد migrations');
    return;
  }

  const target = process.env.DATABASE_URL
    ? 'DATABASE_URL (قاعدة منشورة)'
    : `${process.env.DB_HOST}/${process.env.DB_NAME} (محلية)`;

  const client = new Client(clientConfig());

  try {
    await client.connect();
    console.log(`✅ متصل بـ ${target}`);

    // بعض المُجمّعات (Neon pooler) تُرجع search_path فارغًا
    await client.query('SET search_path TO public, auth, storage');

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    if (files.length === 0) {
      console.log('لا توجد ملفات ترحيل');
      return;
    }

    // هل القاعدة قائمة أصلًا (تحتوي جداول)؟ تُحسب مرة واحدة قبل التنفيذ.
    // مهم: مجموعة 000_* هي «الأساس» (جداول/قيود/دوال) وتُتخطّى كلها
    // على قاعدة قائمة، بينما تُنفَّذ كاملة على قاعدة جديدة.
    const existingSchema = Boolean(
      (
        await client.query(
          `SELECT to_regclass('public.users') AS t`
        )
      ).rows[0]?.t
    );

    let applied = 0;

    for (const file of files) {
      const { rows } = await client.query(
        'SELECT 1 FROM schema_migrations WHERE name = $1',
        [file]
      );

      if (rows.length > 0) {
        console.log(`⏭️  تم سابقًا: ${file}`);
        continue;
      }

      // ─── اعتماد الأساس على قاعدة قائمة (بدون تنفيذ) ───
      if (file.startsWith('000_') && existingSchema) {
        await client.query(
          'INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING',
          [file]
        );
        console.log(`⏭️  اعتماد الأساس (قاعدة قائمة): ${file}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      console.log(`▶️  تشغيل: ${file}`);

      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);

      applied += 1;
      console.log(`✅ تم: ${file}`);
    }

    console.log(`\nاكتمل — طُبّق ${applied} ترحيل جديد`);
  } catch (err) {
    console.error('❌ فشل الترحيل:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
})();
