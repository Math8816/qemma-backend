// ═══════════════════════════════════════════════
//  src/db.js
//  اتصال قاعدة البيانات + سياق RLS تلقائي
//
//  - إذا ضُبط DB_APP_USER يتصل التطبيق بالدور المحدود qemma_app
//  - كل استعلام داخل طلب مستخدم يُنفَّذ في معاملة تضبط هوية RLS
//  - الاستعلامات بلا سياق (مهام داخلية) تمر كما هي
// ═══════════════════════════════════════════════

require('./db-config');
require('./config/env');

const { Pool } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');

const useAppRole = Boolean(process.env.DB_APP_USER);

const rawPool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: useAppRole ? process.env.DB_APP_USER : process.env.DB_USER,
  password: useAppRole ? process.env.DB_APP_PASSWORD : process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  max: Number(process.env.DB_POOL_MAX || 20),
  ssl:
    process.env.NODE_ENV === 'production'
      ? { rejectUnauthorized: false }
      : false,
});

rawPool.on('error', (err) => {
  console.error('❌ DB Pool Error:', err.message);
});

console.log(
  `🔐 DB pool role: ${useAppRole ? 'qemma_app (limited)' : 'owner (privileged)'}`
);

// ─── سياق الطلب (AsyncLocalStorage) ───
const als = new AsyncLocalStorage();

function currentUserId() {
  const store = als.getStore();
  return store?.user?.sub || null;
}

async function applyRlsContext(client, userId) {
  // عند الاتصال بالدور المحدود qemma_app تكون RLS مفعّلة أصلًا
  // (الدور ليس مالكًا ولا يتجاوز RLS)، فلا حاجة لـSET ROLE —
  // واستخدامه يُفقد الدور صلاحياته على مخططات مثل storage.
  if (!useAppRole) {
    await client.query('SET LOCAL role TO authenticated');
  }
  await client.query(
    "SELECT set_config('request.jwt.claim.sub', $1, true)",
    [userId]
  );
}

// ═══════════════════════════════════════════════
//  pool.query — معاملة قصيرة بهوية المستخدم
// ═══════════════════════════════════════════════
async function query(text, params) {
  const userId = currentUserId();
  if (!userId) return rawPool.query(text, params);

  const client = await rawPool.connect();
  try {
    await client.query('BEGIN');
    await applyRlsContext(client, userId);
    const result = await client.query(text, params);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════
//  pool.connect — يضبط الهوية بعد BEGIN مباشرة
// ═══════════════════════════════════════════════
async function connect() {
  const client = await rawPool.connect();
  const userId = currentUserId();
  if (!userId) return client;

  const originalQuery = client.query.bind(client);
  let contextApplied = false;

  client.query = async (...args) => {
    const result = await originalQuery(...args);

    const text = typeof args[0] === 'string' ? args[0] : args[0]?.text;
    if (!contextApplied && typeof text === 'string' && /^\s*BEGIN\b/i.test(text)) {
      contextApplied = true;
      await applyRlsContext(client, userId);
    }

    return result;
  };

  return client;
}

const pool = {
  query,
  connect,
  end: (...args) => rawPool.end(...args),
  on: (...args) => rawPool.on(...args),
  raw: rawPool,
  als,
  currentUserId,
  usingAppRole: useAppRole,
};

module.exports = pool;
