// src/storage/index.js
// ═══════════════════════════════════════════════════════════
// Storage adapter selector.
// STORAGE_BACKEND=disk (local development) | r2/s3 (production)
// ═══════════════════════════════════════════════════════════

const backend = String(process.env.STORAGE_BACKEND || 'disk').toLowerCase();

let adapter;
if (backend === 'r2' || backend === 's3') {
  const { assertR2Config } = require('./r2Client');
  assertR2Config({ needBackupBucket: false, needUploadBucket: true });
  adapter = require('./r2');
} else if (backend === 'disk') {
  adapter = require('./disk');
} else {
  throw new Error(
    `Unknown STORAGE_BACKEND: "${backend}". Available: disk, r2, s3`
  );
}

module.exports = adapter;
