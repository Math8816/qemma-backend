// src/services/backup/index.js
// ═══════════════════════════════════════════════════════════
// Backup Service — Adapter Pattern
// ═══════════════════════════════════════════════════════════

const config = require('./config');
const qbak = require('./qbak');

// ─── Adapters ───
const s3Adapter = require('./adapters/s3.adapter');
const adapters = {
  db: require('./adapters/db.adapter'),
  s3: s3Adapter,
  r2: s3Adapter,
};

if (config.storageType === 's3' || config.storageType === 'r2') {
  const { assertR2Config } = require('../../storage/r2Client');
  assertR2Config({ needBackupBucket: true, needUploadBucket: false });
}

// ─── اختر Adapter حسب .env ───
const adapter = adapters[config.storageType];

if (!adapter) {
  throw new Error(
    `Unknown BACKUP_STORAGE: "${config.storageType}".` +
    `Available:${Object.keys(adapters).join(', ')}`
  );
}

console.log(` Backup storage: ${config.storageType}`);

module.exports = {
  save: (...args) => adapter.save(...args),
  savePrivileged: (...args) => adapter.savePrivileged(...args),
  load: (...args) => adapter.load(...args),
  loadPrivileged: (...args) => adapter.loadPrivileged(...args),
  list: (...args) => adapter.list(...args),
  exportFile: (...args) => adapter.exportFile(...args),
  delete: (...args) => adapter.delete(...args),
  exists: (...args) => adapter.exists(...args),
  scopeOf: (...args) => adapter.scopeOf(...args),
  cleanup: (...args) => adapter.cleanup(...args),
  cleanupPrivileged: (...args) => adapter.cleanupPrivileged(...args),
  encryptLegacyBackups: (...args) => adapter.encryptLegacyBackups(...args),
  encodeFile: qbak.encode,
  decodeFile: qbak.decode,
  isQbakFile: qbak.isQbak,
  getEncryptionKeySource: qbak.getKeySource,
  config,
};