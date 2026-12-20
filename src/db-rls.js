// ═══════════════════════════════════════════════
//  src/db-rls.js
//  اتصال RLS-aware — لكل طلب
// ═══════════════════════════════════════════════

require('./db-config');
const { Pool } = require('pg');

const useAppRole = Boolean(process.env.DB_APP_USER);

const rlsPool = new Pool({
  host:     process.env.DB_HOST,
  port:     Number(process.env.DB_PORT),
  user:     useAppRole ? process.env.DB_APP_USER : process.env.DB_USER,
  password: useAppRole ? process.env.DB_APP_PASSWORD : process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  max:      10,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: false }
    : false,
});

rlsPool.on('error', (err) => {
  console.error('❌ RLS DB Pool Error:', err.message);
});

rlsPool.on('connect', (client) => {
  client.on('error', (err) => {
    console.error('❌ RLS DB client error:', err.message);
  });
  client
    .query('SET search_path TO public, auth, storage')
    .catch((err) => console.error('❌ rls search_path:', err.message));
});

async function applyUserContext(client, user) {
  // ─── ضبط دور authenticated (فقط عند الاتصال المالك) ───
  if (!useAppRole) {
    await client.query('SET LOCAL role TO authenticated');
    await client.query(
      "SELECT set_config('request.jwt.claim.role', $1, true)",
      ['authenticated']
    );
  }

  // ─── ضبط هوية المستخدم ───
  if (user && user.sub) {
    await client.query(
      "SELECT set_config('request.jwt.claim.sub', $1, true)",
      [user.sub]
    );
  }

  if (user && user.tenant_id) {
    await client.query(
      "SELECT set_config('request.jwt.claim.tenant_id', $1, true)",
      [user.tenant_id]
    );
  }

  if (user && user.organization_id) {
    await client.query(
      "SELECT set_config('request.jwt.claim.organization_id', $1, true)",
      [user.organization_id]
    );
  }
}

/**
 * تنفيذ استعلام في جلسة RLS مُعدّة
 * @param {object} user - { sub, tenant_id, organization_id }
 * @param {string} sql - الاستعلام
 * @param {array} params - معاملات الاستعلام
 * @returns {Promise<object>} - { rows, rowCount }
 */
async function queryAsUser(user, sql, params = []) {
  const client = await rlsPool.connect();

  try {
    // ─── بدء Transaction ───
    await client.query('BEGIN');
    await applyUserContext(client, user);

    // ─── تنفيذ الاستعلام ───
    const result = await client.query(sql, params);

    // ─── إنهاء Transaction ───
    await client.query('COMMIT');

    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * معاملة RLS واحدة بعزل REPEATABLE READ — لقراءة لقطة متسقة من عدة جداول
 * (مثل النسخ الاحتياطي) بدل معاملة منفصلة لكل جدول.
 */
async function withRlsTransaction(user, fn) {
  const client = await rlsPool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await applyUserContext(client, user);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { rlsPool, queryAsUser, withRlsTransaction };
