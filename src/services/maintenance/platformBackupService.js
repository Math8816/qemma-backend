// ═══════════════════════════════════════════════════════════
//  💾 Platform-wide backups (stored through the existing backup adapter)
//  The current DB adapter is used until an external storage is configured.
// ═══════════════════════════════════════════════════════════

const crypto = require('crypto');
const servicePool = require('../../db-service');
const backupStorage = require('../backup');
const {
  getGeneratedColumns,
  generatedColumnsFor,
  getJsonColumns,
  jsonColumnsFor,
  restoreValue,
} = require('../backup/columns');
const { getPlatformSettings } = require('../platformSettings');
const { withMaintenanceLock } = require('./maintenanceLock');

const PLATFORM_SCOPE_TYPE = 'platform';
const PLATFORM_SCOPE_ID = '00000000-0000-0000-0000-000000000000';

// Session tokens are intentionally not part of data backups; the current
// developer sessions are preserved on restore. The backups table itself is
// skipped to avoid recursive snapshots, and schema migrations are not data.
const EXCLUDED_TABLES = ['backups', 'schema_migrations', 'refresh_tokens'];

const q = (table) => `"${String(table).replace(/"/g, '""')}"`;

async function getPlatformTables(db = servicePool) {
  const { rows } = await db.query(
    `SELECT tablename
       FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename <> ALL($1::text[])
      ORDER BY tablename`,
    [EXCLUDED_TABLES]
  );
  return rows.map((r) => r.tablename);
}

async function readPlatformTables(db = servicePool) {
  const tables = await getPlatformTables(db);
  const data = {};
  const counts = {};
  let totalRecords = 0;

  for (const table of tables) {
    const { rows } = await db.query(`SELECT * FROM ${q(table)}`);
    data[table] = rows;
    counts[table] = rows.length;
    totalRecords += rows.length;
  }

  return { tables: data, counts, totalRecords, tableNames: tables };
}

function metadataForBackup({ createdBy = null, createdByEmail = null, notes = 'manual', tablesCount = 0, recordsCount = 0 }) {
  return {
    tenant_id: null,
    organization_id: null,
    tables_count: tablesCount,
    records_count: recordsCount,
    created_by: createdBy,
    created_by_email: createdByEmail,
    notes,
    version: '3.0',
  };
}

async function createPlatformBackup({ createdBy = null, createdByEmail = null, notes = 'manual' } = {}) {
  const { tables, counts, totalRecords, tableNames } = await readPlatformTables();
  const id = crypto.randomUUID();
  const backupDate = new Date().toISOString();

  const payload = {
    scope_type: PLATFORM_SCOPE_TYPE,
    scope_id: PLATFORM_SCOPE_ID,
    backup_date: backupDate,
    version: '3.0',
    created_by: createdBy,
    tables,
    counts,
  };

  const saved = await backupStorage.savePrivileged(
    id,
    PLATFORM_SCOPE_TYPE,
    PLATFORM_SCOPE_ID,
    payload,
    metadataForBackup({
      createdBy,
      createdByEmail,
      notes,
      tablesCount: tableNames.length,
      recordsCount: totalRecords,
    })
  );

  // Mirror the current backup behavior: keep the configured number per scope.
  let keep = Number(backupStorage.config.maxBackupsPerScope) || 10;
  try {
    const settings = await getPlatformSettings();
    const configured = Number(settings.autoBackupKeep);
    if (Number.isFinite(configured) && configured >= 1) {
      keep = Math.max(1, Math.min(50, configured));
    }
  } catch {
    /* use the existing default */
  }
  await backupStorage.cleanupPrivileged(PLATFORM_SCOPE_TYPE, PLATFORM_SCOPE_ID, keep);

  return {
    id: saved.id,
    createdAt: saved.createdAt,
    size: saved.sizeBytes,
    sizeCompressed: saved.sizeCompressed,
    totalRecords,
    totalTables: tableNames.length,
    counts,
    backupDate,
    notes,
  };
}

async function importPlatformBackup(fileBuffer, { developerId, developerEmail, ipAddress, userAgent } = {}) {
  const data = await backupStorage.decodeFile(fileBuffer);
  if (
    !data ||
    data.scope_type !== PLATFORM_SCOPE_TYPE ||
    data.scope_id !== PLATFORM_SCOPE_ID ||
    !data.tables ||
    typeof data.tables !== 'object' ||
    Array.isArray(data.tables)
  ) {
    const err = new Error('Invalid platform backup file');
    err.code = 'invalid_backup_file';
    throw err;
  }

  const id = crypto.randomUUID();
  const tableNames = Object.keys(data.tables);
  const counts = data.counts && typeof data.counts === 'object' ? data.counts : {};
  const countValues = Object.values(counts);
  const totalRecords = countValues.length
    ? countValues.reduce((sum, value) => sum + (Number(value) || 0), 0)
    : tableNames.reduce((sum, table) => {
        const rows = data.tables[table];
        return sum + (Array.isArray(rows) ? rows.length : 0);
      }, 0);

  const metadata = metadataForBackup({
    createdBy: developerId || null,
    createdByEmail: developerEmail || null,
    notes: 'imported',
    tablesCount: tableNames.length,
    recordsCount: totalRecords,
  });
  metadata.version = data.version || metadata.version;

  await backupStorage.savePrivileged(
    id,
    PLATFORM_SCOPE_TYPE,
    PLATFORM_SCOPE_ID,
    data,
    metadata
  );

  const result = await restorePlatformBackup(id, {
    developerId,
    developerEmail,
    ipAddress,
    userAgent,
  });

  return { backupId: id, tables: result.tables };
}

async function listPlatformBackups() {
  return backupStorage.list(PLATFORM_SCOPE_TYPE, PLATFORM_SCOPE_ID);
}

async function loadPlatformBackup(id) {
  const { data, metadata } = await backupStorage.load(id);
  if (
    !data ||
    data.scope_type !== PLATFORM_SCOPE_TYPE ||
    data.scope_id !== PLATFORM_SCOPE_ID
  ) {
    throw new Error('Backup scope mismatch');
  }
  return { data, metadata };
}

async function exportPlatformBackup(id) {
  const scope = await backupStorage.scopeOf(id);
  if (
    !scope ||
    scope.scope_type !== PLATFORM_SCOPE_TYPE ||
    scope.scope_id !== PLATFORM_SCOPE_ID
  ) {
    throw new Error('Backup not found');
  }
  return backupStorage.exportFile(id);
}

async function deletePlatformBackup(id) {
  const scope = await backupStorage.scopeOf(id);
  if (!scope || scope.scope_type !== PLATFORM_SCOPE_TYPE || scope.scope_id !== PLATFORM_SCOPE_ID) {
    throw new Error('Backup not found');
  }
  return backupStorage.delete(id);
}

function buildInsert(table, row, generatedSet = new Set(), jsonSet = new Set()) {
  const fields = Object.keys(row).filter((f) => !generatedSet.has(f));
  const columns = fields.map((f) => q(f)).join(', ');
  const placeholders = fields.map((_, i) => `$${i + 1}`).join(', ');
  const values = fields.map((f) => restoreValue(row[f], jsonSet.has(f)));
  return {
    sql: `INSERT INTO ${q(table)} (${columns}) VALUES (${placeholders})`,
    values,
  };
}

function buildUpsert(
  table,
  row,
  conflictColumn,
  generatedSet = new Set(),
  jsonSet = new Set()
) {
  const fields = Object.keys(row).filter((f) => !generatedSet.has(f));
  const columns = fields.map((f) => q(f)).join(', ');
  const placeholders = fields.map((_, i) => `$${i + 1}`).join(', ');
  const updates = fields
    .filter((f) => f !== conflictColumn)
    .map((f) => `${q(f)} = EXCLUDED.${q(f)}`)
    .join(', ');
  return {
    sql: `INSERT INTO ${q(table)} (${columns}) VALUES (${placeholders})
          ON CONFLICT (${q(conflictColumn)}) DO UPDATE SET ${updates}`,
    values: fields.map((f) => restoreValue(row[f], jsonSet.has(f))),
  };
}

async function insertRows(
  client,
  table,
  rows,
  generatedSet = new Set(),
  jsonSet = new Set()
) {
  if (!rows || rows.length === 0) return;
  const chunkSize = 100;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const fields = Object.keys(chunk[0]).filter((f) => !generatedSet.has(f));
    if (fields.length === 0) continue;
    const columns = fields.map((f) => q(f)).join(', ');
    const values = [];
    const groups = [];
    for (const row of chunk) {
      const placeholders = fields.map((f) => {
        values.push(restoreValue(row[f], jsonSet.has(f)));
        return `$${values.length}`;
      });
      groups.push(`(${placeholders.join(', ')})`);
    }
    await client.query(
      `INSERT INTO ${q(table)} (${columns}) VALUES ${groups.join(', ')}`,
      values
    );
  }
}

async function applyPlatformBackup(client, backupData, {
  backupId = null,
  developerId,
  developerEmail,
  ipAddress,
  userAgent,
}) {
  if (!backupData?.tables || typeof backupData.tables !== 'object') {
    throw new Error('Invalid backup payload');
  }

  const developerUsers = await client.query(
    `SELECT * FROM users WHERE role = 'developer'`
  );
  const developerIds = developerUsers.rows.map((r) => r.id);
  const developerTwoFactor = await client.query(
    `SELECT * FROM two_factor_auth
      WHERE user_id = ANY($1::uuid[])`,
    [developerIds]
  );

  // Keep trigger/FK noise out while restoring raw rows in any order.
  await client.query("SET LOCAL session_replication_role = 'replica'");

  const currentTables = await getPlatformTables(client);
  const generatedByTable = await getGeneratedColumns(client);
  const jsonByTable = await getJsonColumns(client);

  // Clear all backed-up data. Current developer auth/session rows are
  // restored separately below to avoid locking the developer out.
  for (const table of currentTables) {
    await client.query(`DELETE FROM ${q(table)}`);
  }
  await client.query(
    `DELETE FROM refresh_tokens WHERE user_id <> ALL($1::uuid[])`,
    [developerIds]
  );

  for (const table of currentTables) {
    await insertRows(
      client,
      table,
      backupData.tables[table] || [],
      generatedColumnsFor(generatedByTable, table),
      jsonColumnsFor(jsonByTable, table)
    );
  }

  // Restore the live developer account on top of the restored snapshot.
  for (const dev of developerUsers.rows) {
    await client.query(
      `DELETE FROM users WHERE email = $1 AND id <> $2`,
      [dev.email, dev.id]
    );
    const upsert = buildUpsert(
      'users',
      dev,
      'id',
      generatedColumnsFor(generatedByTable, 'users'),
      jsonColumnsFor(jsonByTable, 'users')
    );
    await client.query(upsert.sql, upsert.values);
  }

  await client.query(
    `DELETE FROM two_factor_auth WHERE user_id = ANY($1::uuid[])`,
    [developerIds]
  );
  for (const row of developerTwoFactor.rows) {
    const insert = buildInsert(
      'two_factor_auth',
      row,
      generatedColumnsFor(generatedByTable, 'two_factor_auth'),
      jsonColumnsFor(jsonByTable, 'two_factor_auth')
    );
    await client.query(insert.sql, insert.values);
  }

  await client.query(
    `INSERT INTO audit_log
       (user_id, user_email, tenant_id, action, table_name, record_id,
        new_data, ip_address, user_agent)
     VALUES ($1, $2, NULL, 'restore_platform_backup', 'system', NULL, $3, $4, $5)`,
    [
      developerId,
      developerEmail,
      JSON.stringify({
        backupId,
        restoredAt: new Date().toISOString(),
        tables: currentTables.length,
        records: Object.values(backupData.counts || {}).reduce(
          (sum, value) => sum + Number(value || 0),
          0
        ),
      }),
      ipAddress || null,
      userAgent || null,
    ]
  );

  const verify = await client.query(
    `SELECT COUNT(*)::int AS developer
       FROM users
      WHERE id = $1 AND role = 'developer'`,
    [developerId]
  );
  if (verify.rows[0]?.developer !== 1) {
    throw new Error('restore_developer_verification_failed');
  }

  return { tables: currentTables.length };
}

async function restorePlatformBackup(backupId, {
  developerId,
  developerEmail,
  ipAddress,
  userAgent,
}) {
  const { data: backupData } = await loadPlatformBackup(backupId);

  const client = await servicePool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;

    const result = await applyPlatformBackup(client, backupData, {
      backupId,
      developerId,
      developerEmail,
      ipAddress,
      userAgent,
    });

    await client.query('COMMIT');
    inTransaction = false;
    return { backupId, tables: result.tables };
  } catch (err) {
    if (inTransaction) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    client.release();
  }
}

async function runScheduledPlatformBackupIfDue() {
  return withMaintenanceLock(async () => {
    const settings = await getPlatformSettings();
    if (!settings.autoBackupEnabled) {
      return { skipped: true, reason: 'disabled' };
    }

    const intervalHours = Math.max(
      1,
      Math.min(168, Number(settings.autoBackupIntervalHours) || 24)
    );
    const backups = await listPlatformBackups();
    const latest = backups[0]?.createdAt || backups[0]?.created_at || null;
    if (latest) {
      const ageMs = Date.now() - new Date(latest).getTime();
      if (ageMs < intervalHours * 60 * 60 * 1000) {
        return { skipped: true, reason: 'not_due' };
      }
    }

    const created = await createPlatformBackup({
      createdBy: null,
      createdByEmail: 'system',
      notes: 'automatic',
    });
    return { skipped: false, ...created };
  }).catch((err) => {
    if (err.code === 'maintenance_in_progress') {
      return { skipped: true, reason: 'maintenance_in_progress' };
    }
    throw err;
  });
}

function startPlatformBackupScheduler(intervalMs = 5 * 60 * 1000) {
  if (process.env.ADMIN_AUTO_BACKUP_DISABLED === 'true') {
    console.log('⏸️  platform auto-backup scheduler disabled');
    return null;
  }

  const tick = async () => {
    try {
      const result = await runScheduledPlatformBackupIfDue();
      if (result && result.skipped === false) {
        console.log(`💾 automatic platform backup created: ${result.id}`);
      }
    } catch (err) {
      console.error('⚠️ platform auto-backup scheduler error:', err.message);
    }
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 10 * 1000).unref?.();
  console.log('⏱️  platform auto-backup scheduler started');
  return timer;
}

module.exports = {
  PLATFORM_SCOPE_TYPE,
  PLATFORM_SCOPE_ID,
  EXCLUDED_TABLES,
  getPlatformTables,
  createPlatformBackup,
  importPlatformBackup,
  listPlatformBackups,
  loadPlatformBackup,
  exportPlatformBackup,
  deletePlatformBackup,
  restorePlatformBackup,
  applyPlatformBackup,
  runScheduledPlatformBackupIfDue,
  startPlatformBackupScheduler,
};
