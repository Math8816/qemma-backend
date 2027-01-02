// src/services/backup/adapters/db.adapter.js
// ═══════════════════════════════════════════════════════════
// DB Adapter — حفظ النسخ في PostgreSQL
// ═══════════════════════════════════════════════════════════

const zlib = require('zlib');
const { promisify } = require('util');
const pool = require('../../../db');
const servicePool = require('../../../db-service');
const qbak = require('../qbak');

const gunzip = promisify(zlib.gunzip);

// ═══════════════════════════════════════════════════════════
// Save
// ═══════════════════════════════════════════════════════════
async function saveWithDb(db, id, scopeType, scopeId, data, metadata = {}) {
  // 1. Build the encrypted .qbak container (gzip + AES-256-GCM).
  const jsonString = JSON.stringify(data);
  const sizeBytes = Buffer.byteLength(jsonString, 'utf8');
  const fileBuffer = await qbak.encode(data);
  const dataBase64 = fileBuffer.toString('base64');

  // 2. Insert
  const { rows } = await db.query(
    `INSERT INTO backups 
 (id, scope_type, scope_id, tenant_id, organization_id,
 data_compressed, size_bytes, size_compressed_bytes,
 tables_count, records_count, created_by, created_by_email,
 notes, version)
 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
 RETURNING id, created_at`,
    [
      id,
      scopeType,
      scopeId,
      metadata.tenant_id || null,
      metadata.organization_id || null,
      dataBase64,
      sizeBytes,
      fileBuffer.length,
      metadata.tables_count || 0,
      metadata.records_count || 0,
      metadata.created_by || null,
      metadata.created_by_email || null,
      metadata.notes || null,
      metadata.version || '2.1',
    ]
  );

  return {
    id: rows[0].id,
    createdAt: rows[0].created_at,
    sizeBytes,
    sizeCompressed: fileBuffer.length,
    ratio: (fileBuffer.length / sizeBytes).toFixed(2),
  };
}

function save(...args) {
  return saveWithDb(pool, ...args);
}

// Writes that must persist even if the HTTP client times out (for example
// the mandatory pre-wipe snapshot).
function savePrivileged(...args) {
  return saveWithDb(servicePool, ...args);
}

// ═══════════════════════════════════════════════════════════
// List — يُرجع حقولاً موحدة
// ═══════════════════════════════════════════════════════════
async function list(scopeType, scopeId) {
  const { rows } = await pool.query(
    `SELECT id, scope_type, scope_id, size_bytes, 
 size_compressed_bytes, tables_count, records_count,
 created_by_email, created_at, notes, version
 FROM backups
 WHERE scope_type = $1 AND scope_id = $2
   AND storage_backend = 'db'
 ORDER BY created_at DESC`,
    [scopeType, scopeId]
  );

  return rows.map((r) => ({
    id: r.id,
    name: `backup-${r.id}.qbak`,              // name مُولَّد
    scopeType: r.scope_type,
    scopeId: r.scope_id,
    sizeBytes: r.size_bytes,
    size: r.size_bytes,                        // alias
    sizeCompressed: r.size_compressed_bytes,
    tablesCount: r.tables_count,
    recordsCount: r.records_count,
    createdBy: r.created_by_email,
    createdAt: r.created_at,
    created_at: r.created_at,                  // alias
    updated_at: r.created_at,                  // alias
    notes: r.notes,
    version: r.version,
  }));
}

// ═══════════════════════════════════════════════════════════
// Exists — آمن (لا يرمي)
// ═══════════════════════════════════════════════════════════
async function exists(id) {
  try {
    if (!id || id === 'undefined' || id === 'null') return false;
    const { rows } = await pool.query(
      `SELECT 1 FROM backups
        WHERE id = $1 AND storage_backend = 'db' LIMIT 1`,
      [id]
    );
    return rows.length > 0;
  } catch (err) {
    // UUID غير صالح → 22P02
    if (err.code === '22P02') return false;
    console.error('exists error:', err.message);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════
// Load — آمن
// ═══════════════════════════════════════════════════════════
async function loadWithDb(db, id) {
  if (!id || id === 'undefined' || id === 'null') {
    throw new Error('Backup not found');
  }

  let rows;
  try {
    const res = await db.query(
      `SELECT data_compressed, size_bytes, tables_count, 
 records_count, created_at, version
 FROM backups WHERE id = $1 AND storage_backend = 'db'`,
      [id]
    );
    rows = res.rows;
  } catch (err) {
    if (err.code === '22P02') throw new Error('Backup not found');
    throw err;
  }

  if (rows.length === 0) {
    throw new Error('Backup not found');
  }

  const row = rows[0];

  // ─── QBAK الحالي أو مخزن JSON المضغوط القديم ───
  const stored = Buffer.from(row.data_compressed, 'base64');
  let data;
  if (qbak.isQbak(stored)) {
    data = await qbak.decode(stored);
  } else {
    // Legacy backup written before AES-256-GCM support: gzip(JSON).
    const jsonBuffer = await gunzip(stored);
    data = JSON.parse(jsonBuffer.toString('utf8'));
  }

  return {
    data,
    metadata: {
      id,
      sizeBytes: row.size_bytes,
      tablesCount: row.tables_count,
      recordsCount: row.records_count,
      createdAt: row.created_at,
      version: row.version,
      encrypted: qbak.isQbak(stored),
    },
  };
}

function load(id) {
  return loadWithDb(pool, id);
}

// Used by privileged restore paths so the backup is read without opening an
// RLS request transaction that could block the restore's DDL.
function loadPrivileged(id) {
  return loadWithDb(servicePool, id);
}

// ═══════════════════════════════════════════════════════════
// Export — ملف.qbak مشفر ومنضغط
// ═══════════════════════════════════════════════════════════
async function exportFile(id) {
  if (!id || id === 'undefined' || id === 'null') {
    throw new Error('Backup not found');
  }

  let rows;
  try {
    const res = await pool.query(
      `SELECT data_compressed FROM backups
        WHERE id = $1 AND storage_backend = 'db'`,
      [id]
    );
    rows = res.rows;
  } catch (err) {
    if (err.code === '22P02') throw new Error('Backup not found');
    throw err;
  }

  if (rows.length === 0) throw new Error('Backup not found');

  const stored = Buffer.from(rows[0].data_compressed, 'base64');
  if (qbak.isQbak(stored)) return stored;

  // Legacy gzip(JSON) backup: upgrade it to .qbak at download time.
  const jsonBuffer = await gunzip(stored);
  const data = JSON.parse(jsonBuffer.toString('utf8'));
  return qbak.encode(data);
}

// ═══════════════════════════════════════════════════════════
// Remove — آمن
// ═══════════════════════════════════════════════════════════
async function remove(id) {
  if (!id || id === 'undefined' || id === 'null') {
    return { deleted: false };
  }

  try {
    const { rowCount } = await pool.query(
      `DELETE FROM backups WHERE id = $1 AND storage_backend = 'db'`,
      [id]
    );
    return { deleted: rowCount > 0 };
  } catch (err) {
    if (err.code === '22P02') return { deleted: false };
    throw err;
  }
}

// ═══════════════════════════════════════════════════════════
// Cleanup (احتفظ بأحدث N)
// ═══════════════════════════════════════════════════════════
async function cleanupWithDb(db, scopeType, scopeId, keepCount = 10) {
  const { rowCount } = await db.query(
    `DELETE FROM backups
 WHERE storage_backend = 'db'
   AND id IN (
   SELECT id FROM backups
   WHERE scope_type = $1 AND scope_id = $2
     AND storage_backend = 'db'
   ORDER BY created_at DESC
   OFFSET $3
   )`,
    [scopeType, scopeId, keepCount]
  );
  return { deleted: rowCount };
}

function cleanup(...args) {
  return cleanupWithDb(pool, ...args);
}

function cleanupPrivileged(...args) {
  return cleanupWithDb(servicePool, ...args);
}

// One-time, idempotent upgrade of old gzip(JSON) rows to encrypted .qbak.
async function encryptLegacyBackups() {
  const { rows } = await servicePool.query(
    "SELECT id, data_compressed FROM backups WHERE storage_backend = 'db'"
  );
  let migrated = 0;
  let failed = 0;

  for (const row of rows) {
    const stored = Buffer.from(row.data_compressed, 'base64');
    if (qbak.isQbak(stored)) continue;

    try {
      const jsonBuffer = await gunzip(stored);
      const data = JSON.parse(jsonBuffer.toString('utf8'));
      const file = await qbak.encode(data);
      await servicePool.query(
        `UPDATE backups
 SET data_compressed = $1,
 size_compressed_bytes = $2
 WHERE id = $3`,
        [file.toString('base64'), file.length, row.id]
      );
      migrated++;
    } catch (err) {
      failed++;
      console.error(
        ` Failed to encrypt legacy backup ${row.id}:`,
        err.message
      );
    }
  }

  return { total: rows.length, migrated, failed };
}

// ═══════════════════════════════════════════════════════════
// Scope Of — لعمليات التحقق من الملكية
// ═══════════════════════════════════════════════════════════
async function scopeOf(id) {
  try {
    if (!id || id === 'undefined' || id === 'null') return null;
    const { rows } = await pool.query(
      `SELECT scope_type, scope_id FROM backups
        WHERE id = $1 AND storage_backend = 'db'`,
      [id]
    );
    return rows[0] || null;
  } catch (err) {
    if (err.code === '22P02') return null;
    throw err;
  }
}

module.exports = {
  save,
  savePrivileged,
  load,
  loadPrivileged,
  list,
  exportFile,
  delete: remove,
  exists,
  scopeOf,
  cleanup,
  cleanupPrivileged,
  encryptLegacyBackups,
};