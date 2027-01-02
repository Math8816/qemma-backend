// src/services/backup/adapters/s3.adapter.js
// ═══════════════════════════════════════════════════════════
// S3/R2 Adapter — Backup bytes in object storage, metadata in PostgreSQL.
// ═══════════════════════════════════════════════════════════

const zlib = require('zlib');
const { promisify } = require('util');
const {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} = require('@aws-sdk/client-s3');

const pool = require('../../../db');
const servicePool = require('../../../db-service');
const qbak = require('../qbak');
const {
  getR2Client,
  getR2Config,
  assertR2Config,
} = require('../../../storage/r2Client');

const gunzip = promisify(zlib.gunzip);

function backupBucket() {
  const config = assertR2Config({ needBackupBucket: true });
  return config.backupBucket;
}

function backupPrefix() {
  return getR2Config().backupPrefix || 'backups';
}

function safeSegment(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function backupKey(scopeType, scopeId, id) {
  return [
    backupPrefix(),
    safeSegment(scopeType),
    safeSegment(scopeId),
    `${safeSegment(id)}.qbak`,
  ].join('/');
}

async function putBackupObject(bucket, key, buffer) {
  const client = getR2Client();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buffer,
      ContentType: 'application/octet-stream',
    })
  );
}

async function getBackupObject(bucket, key) {
  const client = getR2Client();
  try {
    const response = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key })
    );
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      throw new Error('Backup not found');
    }
    throw err;
  }
}

async function deleteBackupObject(bucket, key) {
  const client = getR2Client();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      return;
    }
    throw err;
  }
}

async function decodeBackup(buffer) {
  if (qbak.isQbak(buffer)) {
    return { data: await qbak.decode(buffer), encrypted: true };
  }

  // Defensive fallback for any legacy gzip(JSON) object accidentally uploaded.
  const jsonBuffer = await gunzip(buffer);
  return { data: JSON.parse(jsonBuffer.toString('utf8')), encrypted: false };
}

async function saveWithDb(db, id, scopeType, scopeId, data, metadata = {}) {
  const jsonString = JSON.stringify(data);
  const sizeBytes = Buffer.byteLength(jsonString, 'utf8');
  const fileBuffer = await qbak.encode(data);
  const bucket = backupBucket();
  const key = backupKey(scopeType, scopeId, id);

  await putBackupObject(bucket, key, fileBuffer);

  try {
    const { rows } = await db.query(
      `INSERT INTO backups
        (id, scope_type, scope_id, tenant_id, organization_id,
         data_compressed, size_bytes, size_compressed_bytes,
         tables_count, records_count, created_by, created_by_email,
         notes, version, storage_backend, storage_bucket, storage_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               'r2', $15, $16)
       RETURNING id, created_at`,
      [
        id,
        scopeType,
        scopeId,
        metadata.tenant_id || null,
        metadata.organization_id || null,
        '',
        sizeBytes,
        fileBuffer.length,
        metadata.tables_count || 0,
        metadata.records_count || 0,
        metadata.created_by || null,
        metadata.created_by_email || null,
        metadata.notes || null,
        metadata.version || '2.1',
        bucket,
        key,
      ]
    );

    return {
      id: rows[0].id,
      createdAt: rows[0].created_at,
      sizeBytes,
      sizeCompressed: fileBuffer.length,
      ratio: (fileBuffer.length / sizeBytes).toFixed(2),
    };
  } catch (err) {
    // Do not leave an orphan object if the metadata insert fails.
    await deleteBackupObject(bucket, key).catch(() => {});
    throw err;
  }
}

function save(...args) {
  return saveWithDb(pool, ...args);
}

function savePrivileged(...args) {
  return saveWithDb(servicePool, ...args);
}

async function list(scopeType, scopeId) {
  const { rows } = await pool.query(
    `SELECT id, scope_type, scope_id, size_bytes,
            size_compressed_bytes, tables_count, records_count,
            created_by_email, created_at, notes, version
       FROM backups
      WHERE scope_type = $1
        AND scope_id = $2
        AND storage_backend = 'r2'
        AND storage_key IS NOT NULL
      ORDER BY created_at DESC`,
    [scopeType, scopeId]
  );

  return rows.map((r) => ({
    id: r.id,
    name: `backup-${r.id}.qbak`,
    scopeType: r.scope_type,
    scopeId: r.scope_id,
    sizeBytes: r.size_bytes,
    size: r.size_bytes,
    sizeCompressed: r.size_compressed_bytes,
    tablesCount: r.tables_count,
    recordsCount: r.records_count,
    createdBy: r.created_by_email,
    createdAt: r.created_at,
    created_at: r.created_at,
    updated_at: r.created_at,
    notes: r.notes,
    version: r.version,
  }));
}

async function exists(id) {
  try {
    if (!id || id === 'undefined' || id === 'null') return false;
    const { rows } = await pool.query(
      `SELECT 1 FROM backups
        WHERE id = $1 AND storage_backend = 'r2' AND storage_key IS NOT NULL
        LIMIT 1`,
      [id]
    );
    return rows.length > 0;
  } catch (err) {
    if (err.code === '22P02') return false;
    console.error('exists error:', err.message);
    return false;
  }
}

async function loadWithDb(db, id) {
  if (!id || id === 'undefined' || id === 'null') {
    throw new Error('Backup not found');
  }

  let rows;
  try {
    const res = await db.query(
      `SELECT storage_bucket, storage_key, size_bytes, tables_count,
              records_count, created_at, version
         FROM backups
        WHERE id = $1 AND storage_backend = 'r2'`,
      [id]
    );
    rows = res.rows;
  } catch (err) {
    if (err.code === '22P02') throw new Error('Backup not found');
    throw err;
  }

  if (rows.length === 0 || !rows[0].storage_key) {
    throw new Error('Backup not found');
  }

  const row = rows[0];
  const bucket = row.storage_bucket || backupBucket();
  const fileBuffer = await getBackupObject(bucket, row.storage_key);
  const { data, encrypted } = await decodeBackup(fileBuffer);

  return {
    data,
    metadata: {
      id,
      sizeBytes: row.size_bytes,
      tablesCount: row.tables_count,
      recordsCount: row.records_count,
      createdAt: row.created_at,
      version: row.version,
      encrypted,
    },
  };
}

function load(id) {
  return loadWithDb(pool, id);
}

function loadPrivileged(id) {
  return loadWithDb(servicePool, id);
}

async function exportFile(id) {
  if (!id || id === 'undefined' || id === 'null') {
    throw new Error('Backup not found');
  }

  let rows;
  try {
    const res = await pool.query(
      `SELECT storage_bucket, storage_key
         FROM backups
        WHERE id = $1 AND storage_backend = 'r2'`,
      [id]
    );
    rows = res.rows;
  } catch (err) {
    if (err.code === '22P02') throw new Error('Backup not found');
    throw err;
  }

  if (rows.length === 0 || !rows[0].storage_key) {
    throw new Error('Backup not found');
  }

  const bucket = rows[0].storage_bucket || backupBucket();
  return getBackupObject(bucket, rows[0].storage_key);
}

async function remove(id) {
  if (!id || id === 'undefined' || id === 'null') {
    return { deleted: false };
  }

  let rows;
  try {
    const res = await pool.query(
      `SELECT storage_bucket, storage_key
         FROM backups
        WHERE id = $1 AND storage_backend = 'r2'`,
      [id]
    );
    rows = res.rows;
  } catch (err) {
    if (err.code === '22P02') return { deleted: false };
    throw err;
  }

  if (rows.length === 0) return { deleted: false };

  const row = rows[0];
  if (row.storage_key) {
    await deleteBackupObject(row.storage_bucket || backupBucket(), row.storage_key);
  }

  const { rowCount } = await pool.query(
    'DELETE FROM backups WHERE id = $1',
    [id]
  );
  return { deleted: rowCount > 0 };
}

async function cleanupWithDb(db, scopeType, scopeId, keepCount = 10) {
  const { rows } = await db.query(
    `SELECT id, storage_bucket, storage_key
       FROM backups
      WHERE scope_type = $1
        AND scope_id = $2
        AND storage_backend = 'r2'
        AND storage_key IS NOT NULL
      ORDER BY created_at DESC
      OFFSET $3`,
    [scopeType, scopeId, keepCount]
  );

  if (rows.length === 0) return { deleted: 0 };

  for (const row of rows) {
    await deleteBackupObject(row.storage_bucket || backupBucket(), row.storage_key);
  }

  const ids = rows.map((row) => row.id);
  const { rowCount } = await db.query(
    'DELETE FROM backups WHERE id = ANY($1::uuid[])',
    [ids]
  );
  return { deleted: rowCount };
}

function cleanup(...args) {
  return cleanupWithDb(pool, ...args);
}

function cleanupPrivileged(...args) {
  return cleanupWithDb(servicePool, ...args);
}

// R2 objects are always written as encrypted .qbak. There is nothing legacy
// to upgrade in object storage.
async function encryptLegacyBackups() {
  return { total: 0, migrated: 0, failed: 0 };
}

async function scopeOf(id) {
  try {
    if (!id || id === 'undefined' || id === 'null') return null;
    const { rows } = await pool.query(
      `SELECT scope_type, scope_id FROM backups
        WHERE id = $1 AND storage_backend = 'r2'`,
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
