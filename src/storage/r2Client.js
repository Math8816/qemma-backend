// src/storage/r2Client.js
// ═══════════════════════════════════════════════════════════
// Cloudflare R2 client (S3-compatible).
// Shared by backup storage and user-upload storage.
// ═══════════════════════════════════════════════════════════

const { S3Client } = require('@aws-sdk/client-s3');

let cachedClient = null;
let cachedFingerprint = '';

function readEnv(...names) {
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function getR2Config() {
  const accountId = readEnv('R2_ACCOUNT_ID');
  const endpoint =
    readEnv('R2_ENDPOINT', 'S3_ENDPOINT') ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');

  return {
    accountId,
    endpoint,
    region: readEnv('R2_REGION', 'S3_REGION') || 'auto',
    accessKeyId: readEnv('R2_ACCESS_KEY_ID', 'S3_ACCESS_KEY'),
    secretAccessKey: readEnv('R2_SECRET_ACCESS_KEY', 'S3_SECRET_KEY'),
    backupBucket: readEnv('R2_BACKUP_BUCKET', 'S3_BUCKET'),
    uploadBucket: readEnv('R2_UPLOAD_BUCKET', 'S3_UPLOAD_BUCKET'),
    backupPrefix: readEnv('R2_BACKUP_PREFIX') || 'backups',
    uploadPrefix: readEnv('R2_UPLOAD_PREFIX') || 'uploads',
  };
}

function missingConfig(
  config,
  { needBackupBucket = true, needUploadBucket = false } = {}
) {
  const missing = [];
  if (!config.endpoint) missing.push('R2_ENDPOINT or R2_ACCOUNT_ID');
  if (!config.accessKeyId) missing.push('R2_ACCESS_KEY_ID');
  if (!config.secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
  if (needBackupBucket && !config.backupBucket) missing.push('R2_BACKUP_BUCKET');
  if (needUploadBucket && !config.uploadBucket) missing.push('R2_UPLOAD_BUCKET');
  return missing;
}

function assertR2Config(options = {}) {
  const config = getR2Config();
  const missing = missingConfig(config, options);
  if (missing.length > 0) {
    const error = new Error(
      `Cloudflare R2 is not configured. Missing: ${missing.join(', ')}`
    );
    error.code = 'R2_CONFIG_MISSING';
    throw error;
  }
  return config;
}

function getR2Client() {
  const config = assertR2Config({ needBackupBucket: false });
  const fingerprint = [
    config.endpoint,
    config.region,
    config.accessKeyId,
    config.secretAccessKey,
  ].join('|');

  if (!cachedClient || cachedFingerprint !== fingerprint) {
    // R2 implements the S3 API but not every optional AWS feature. Disabling
    // default flexible checksums avoids unnecessary R2 compatibility issues.
    cachedClient = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
    cachedFingerprint = fingerprint;
  }

  return cachedClient;
}

module.exports = {
  getR2Client,
  getR2Config,
  assertR2Config,
  readEnv,
};
