// src/services/backup/config.js
// ═══════════════════════════════════════════════════════════
// Backup Configuration
// ═══════════════════════════════════════════════════════════

module.exports = {
  // ─── Storage Adapter ───
  // 'db'  → PostgreSQL (default / local development)
  // 'r2'  → Cloudflare R2 (S3-compatible; production)
  // 's3'  → Amazon S3 / other S3-compatible endpoint
  storageType: process.env.BACKUP_STORAGE || 'db',

  // ─── Limits ───
  maxBackupsPerScope: parseInt(process.env.BACKUP_MAX || '10', 10),
  maxSizeBytes: 50 * 1024 * 1024,   // 50 MB compressed

  // ─── Compression ───
  compress: true,
  compressionLevel: 6,   // 0-9

  // ─── S3 Config (للمستقبل) ───
  s3: {
    bucket: process.env.S3_BUCKET,
    region: process.env.S3_REGION || 'eu-central-1',
    accessKey: process.env.S3_ACCESS_KEY,
    secretKey: process.env.S3_SECRET_KEY,
    endpoint: process.env.S3_ENDPOINT,   // للـ R2 / MinIO
  },

  // ─── Disk Config (fallback) ───
  disk: {
    path: process.env.STORAGE_PATH || './storage/backups',
  },
};