// ═══════════════════════════════════════════════
//  src/db-service.js
//  اتصال مميز (privileged) للعمليات التي تسبق المصادقة:
//  تسجيل الدخول، التسجيل، استرداد كلمة المرور، الدعوات.
//
//  يستخدم DB_SERVICE_USER / DB_SERVICE_PASSWORD إن وُجدا،
//  وإلا يعود إلى DB_USER / DB_PASSWORD (الوضع الحالي).
// ═══════════════════════════════════════════════

require('./db-config');

const { Pool } = require('pg');

const user = process.env.DB_SERVICE_USER || process.env.DB_USER;
const password = process.env.DB_SERVICE_PASSWORD || process.env.DB_PASSWORD;

const servicePool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user,
  password,
  database: process.env.DB_NAME,
  max: Number(process.env.DB_SERVICE_POOL_MAX || 10),
  ssl:
    process.env.NODE_ENV === 'production'
      ? { rejectUnauthorized: false }
      : false,
});

servicePool.on('error', (err) => {
  console.error('❌ Service DB Pool Error:', err.message);
});

servicePool.on('connect', (client) => {
  client.on('error', (err) => {
    console.error('❌ Service DB client error:', err.message);
  });
  client
    .query('SET search_path TO public, auth, storage')
    .catch((err) => console.error('❌ service search_path:', err.message));
});

console.log(
  `🔐 Service pool user: ${user}${process.env.DB_SERVICE_USER ? ' (explicit)' : ' (fallback)'}`
);

module.exports = servicePool;
