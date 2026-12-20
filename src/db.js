// ═══════════════════════════════════════════════
//  src/db.js
//  اتصال قاعدة البيانات + سياق RLS تلقائي
//
//  - DB_APP_USER يفعّل الاتصال بالدور المحدود qemma_app
//  - معاملة واحدة لكل طلب + SAVEPOINT لكل استعلام
//    (بدل معاملة كاملة لكل استعلام)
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

// بعض مُجمّعات الاتصال (مثل Neon pooler) تُرجع search_path فارغًا
rawPool.on('connect', (client) => {
  // A client checked out for a request transaction is no longer managed by
  // the pool. Without this listener a backend termination (e.g. Neon
  // idle-in-transaction timeout) raises an uncaught 'error' event.
  client.on('error', (err) => {
    console.error('❌ DB client error:', err.message);
  });
  client
    .query('SET search_path TO public, auth, storage')
    .catch((err) => console.error('❌ search_path:', err.message));
});

console.log(
  `🔐 DB pool role: ${useAppRole ? 'qemma_app (limited)' : 'owner (privileged)'}`
);

if (!useAppRole && process.env.NODE_ENV === 'production') {
  console.warn(
    '⚠️ DB_APP_USER غير مضبوط — الاتصال بصلاحية owner: RLS لا يُطبَّق على استعلامات pool. ' +
    'اضبط DB_APP_USER وDB_APP_PASSWORD في بيئة الإنتاج.'
  );
}

// ─── سياق الطلب (AsyncLocalStorage) ───
const als = new AsyncLocalStorage();

function getStore() {
  return als.getStore() || null;
}

function currentUserId() {
  return getStore()?.user?.sub || null;
}

async function applyRlsContext(client, userId) {
  // الاتصال بالدور المحدود يخضع لـRLS أصلًا، فلا حاجة لـSET ROLE
  // (واستخدامه يُفقد الدور صلاحياته على مخططات مثل storage).
  if (!useAppRole) {
    await client.query('SET LOCAL role TO authenticated');
  }
  await client.query(
    "SELECT set_config('request.jwt.claim.sub', $1, true)",
    [userId]
  );
}

// ─── الحصول على معاملة الطلب (كسولة) ───
async function acquireTx(store) {
  if (store.tx) return store.tx.client;
  if (store.txPromise) return store.txPromise;

  store.txPromise = (async () => {
    const client = await rawPool.connect();
    try {
      await client.query('BEGIN');
      await applyRlsContext(client, store.user.sub);
      store.tx = { client, finished: false };
      return client;
    } catch (err) {
      client.release();
      throw err;
    }
  })();

  return store.txPromise;
}

// ═══════════════════════════════════════════════
//  pool.query — يستخدم معاملة الطلب + SAVEPOINT
// ═══════════════════════════════════════════════
async function query(text, params) {
  const store = getStore();
  if (!store || !store.user?.sub) return rawPool.query(text, params);

  // تسلسل الاستعلامات على اتصال الطلب الواحد
  // (يمنع تحذير pg عن تنفيذ استعلامين متزامنين على نفس الاتصال)
  const run = async () => {
    const client = await acquireTx(store);

    await client.query('SAVEPOINT rls_sp');
    try {
      const result = await client.query(text, params);
      await client.query('RELEASE SAVEPOINT rls_sp');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK TO SAVEPOINT rls_sp');
      } catch {
        // المعاملة قد تكون منتهية — تجاهل
      }
      throw err;
    }
  };

  const previous = store.queryChain || Promise.resolve();
  const task = previous.then(run, run);
  store.queryChain = task.catch(() => {});
  return task;
}

// ═══════════════════════════════════════════════
//  pool.connect — اتصال مستقل بسياق RLS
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

// ═══════════════════════════════════════════════
//  إنهاء معاملة الطلب (COMMIT أو ROLLBACK)
// ═══════════════════════════════════════════════
async function finalizeRequest(store, aborted) {
  if (!store || store.finalized) return;
  store.finalized = true;

  try {
    if (store.txPromise) await store.txPromise;
  } catch {
    // فشل الحصول على الاتصال — لا شيء لإنهائه
    return;
  }

  const tx = store.tx;
  if (!tx || tx.finished) return;
  tx.finished = true;

  // انتظر انتهاء أي استعلام جارٍ قبل إغلاق المعاملة
  if (store.queryChain) {
    try {
      await store.queryChain;
    } catch {
      // أخطاء الاستعلامات سبق التعامل معها
    }
  }

  try {
    await tx.client.query(aborted ? 'ROLLBACK' : 'COMMIT');
  } catch (err) {
    console.error('❌ RLS tx finalize error:', err.message);
    try {
      await tx.client.query('ROLLBACK');
    } catch {
      // تجاهل
    }
  } finally {
    tx.client.release();
  }
}

const pool = {
  query,
  connect,
  end: (...args) => rawPool.end(...args),
  on: (...args) => rawPool.on(...args),
  raw: rawPool,
  als,
  currentUserId,
  finalizeRequest,
  usingAppRole: useAppRole,
};

module.exports = pool;
