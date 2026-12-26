// src/services/backup/backupService.js
// ═══════════════════════════════════════════════════════════
//  🎯 Backup Service — منطق النسخ (generic)
//  ✅ الاستعادة ذرّية: معاملة واحدة، أو تراجع كامل
// ═══════════════════════════════════════════════════════════

const crypto = require('crypto');
const backupStorage = require('./index');
const {
  getGeneratedColumns,
  generatedColumnsFor,
  getJsonColumns,
  jsonColumnsFor,
  restoreValue,
} = require('./columns');
const { withRlsTransaction } = require('../../db-rls');
const servicePool = require('../../db-service');
const { resetAnalyticsVisitsSequence } = require('./sequences');

const TENANT_TABLES = [
  'users', 'branches', 'units', 'categories', 'companies', 'regions',
  'sales_reps', 'products', 'product_units',
  'pharmacy_product_details', 'product_batches', 'active_ingredients',
  'inventory_batch_allocations', 'stock',
  'inventory_log', 'customers', 'suppliers', 'accounting_periods',
  'ledger_entries',
  'period_closing_log', 'sales_invoices',
  'sales_invoice_items', 'purchase_invoices', 'purchase_invoice_items',
  'returns', 'return_items', 'treasury_accounts', 'treasury_transactions',
  'treasury_transfers', 'cash_shifts', 'cash_counts',
  'transactions', 'operating_expenses', 'operating_expense_entries',
  'loyalty_tiers', 'loyalty_points', 'loyalty_transactions',
  'employee_achievements', 'employee_activity', 'settings', 'notifications',
  'audit_log', 'idempotency_keys', 'trial_signups', 'password_resets',
  'email_verifications', 'analytics_visits',
];

const ORG_SCOPED_TABLES = ['branches'];

// ═══════════════════════════════════════════════════════════
//  📥 Fetch a table
// ═══════════════════════════════════════════════════════════
async function fetchTable(db, table, scopeId, scopeType, tenantIds) {
  let sql, params;

  if (table === 'analytics_visits' && scopeType === 'organization') {
    if (tenantIds.length === 0) {
      sql = `SELECT * FROM analytics_visits WHERE organization_id = $1`;
      params = [scopeId];
    } else {
      sql = `SELECT * FROM analytics_visits
             WHERE organization_id = $1 OR tenant_id = ANY($2::text[])`;
      params = [scopeId, tenantIds];
    }
  } else if (ORG_SCOPED_TABLES.includes(table) && scopeType === 'organization') {
    sql = `SELECT * FROM ${table} WHERE organization_id = $1`;
    params = [scopeId];
  } else if (scopeType === 'organization') {
    if (tenantIds.length === 0) return [];
    sql = `SELECT * FROM ${table} WHERE tenant_id = ANY($1::uuid[])`;
    params = [tenantIds];
  } else {
    sql = `SELECT * FROM ${table} WHERE tenant_id = $1`;
    params = [scopeId];
  }

  if (table === 'users') {
    sql += ` AND role != 'developer'`;
  }

  const result = await db.query(sql, params);
  return result.rows || [];
}

// ═══════════════════════════════════════════════════════════
//  💾 Create Backup
// ═══════════════════════════════════════════════════════════
async function createBackup(user, scopeId, scopeType, metadata = {}) {
  // Read every table inside one REPEATABLE READ RLS transaction so the
  // snapshot is internally consistent even while the store is in use.
  const tables = {};
  const counts = {};
  await withRlsTransaction(user, async (client) => {
    // 1. Get tenantIds (للسلاسل)
    let tenantIds = [scopeId];
    if (scopeType === 'organization') {
      const r = await client.query(
        `SELECT id FROM tenants WHERE organization_id = $1`,
        [scopeId]
      );
      tenantIds = (r.rows || []).map((t) => t.id);
    }

    // 2. Fetch all tables sequentially on the same snapshot/client.
    for (const table of TENANT_TABLES) {
      const rows = await fetchTable(
        client,
        table,
        scopeId,
        scopeType,
        tenantIds
      );
      tables[table] = rows;
      counts[table] = rows.length;
    }
  });

  // 3. Build backup data
  const totalRecords = Object.values(counts).reduce((s, c) => s + c, 0);

  const backupData = {
    scope_id: scopeId,
    scope_type: scopeType,
    tenant_id: user.tenant_id || null,
    organization_id: user.organization_id || null,
    backup_date: new Date().toISOString(),
    version: '2.1',
    created_by: user.sub,
    tables,
    counts,
  };

  // 4. Save via Adapter
  const id = crypto.randomUUID();
  const saved = await backupStorage.savePrivileged(id, scopeType, scopeId, backupData, {
    tenant_id: user.tenant_id || null,
    organization_id: user.organization_id || null,
    tables_count: TENANT_TABLES.length,
    records_count: totalRecords,
    created_by: metadata.createdBy || user.sub,
    created_by_email: metadata.createdByEmail || user.email,
    notes: metadata.notes || null,
    version: '2.1',
  });

  // 5. Cleanup old (احتفظ بأحدث 10)
  await backupStorage.cleanupPrivileged(scopeType, scopeId, backupStorage.config.maxBackupsPerScope);

  return {
    id: saved.id,
    scopeId,
    scopeType,
    totalRecords,
    totalTables: TENANT_TABLES.length,
    size: saved.sizeBytes,
    sizeCompressed: saved.sizeCompressed,
    counts,
    backupDate: backupData.backup_date,
  };
}

// ═══════════════════════════════════════════════════════════
//  📤 Import .qbak — حفظ الملف ثم استعادته
// ═══════════════════════════════════════════════════════════
async function importBackup(user, scopeId, scopeType, fileBuffer) {
  const backupData = await backupStorage.decodeFile(fileBuffer);
  if (
    !backupData ||
    backupData.scope_id !== scopeId ||
    backupData.scope_type !== scopeType ||
    !backupData.tables ||
    typeof backupData.tables !== 'object' ||
    Array.isArray(backupData.tables)
  ) {
    throw new Error('Backup scope mismatch or invalid payload');
  }

  const id = crypto.randomUUID();
  const tableNames = Object.keys(backupData.tables);
  const counts =
    backupData.counts && typeof backupData.counts === 'object'
      ? backupData.counts
      : {};
  const countValues = Object.values(counts);
  const totalRecords = countValues.length
    ? countValues.reduce((sum, value) => sum + (Number(value) || 0), 0)
    : tableNames.reduce((sum, table) => {
        const rows = backupData.tables[table];
        return sum + (Array.isArray(rows) ? rows.length : 0);
      }, 0);

  await backupStorage.savePrivileged(id, scopeType, scopeId, backupData, {
    tenant_id: user.tenant_id || null,
    organization_id: user.organization_id || null,
    tables_count: tableNames.length,
    records_count: totalRecords,
    created_by: user.sub,
    created_by_email: user.email,
    notes: 'imported',
    version: backupData.version || '2.1',
  });

  await backupStorage.cleanupPrivileged(
    scopeType,
    scopeId,
    backupStorage.config.maxBackupsPerScope
  );

  const result = await restoreBackup(user, id, scopeId, scopeType);
  return {
    backupId: id,
    scopeId,
    scopeType,
    totalRecords,
    tables: tableNames.length,
    ...result,
  };
}

// ═══════════════════════════════════════════════════════════
//  📥 Restore Backup — ذرّية بالكامل
// ═══════════════════════════════════════════════════════════
async function restoreBackup(user, backupId, scopeId, scopeType) {
  // 1. تحميل والتحقق قبل أي حذف
  const { data: backupData, metadata } = await backupStorage.loadPrivileged(backupId);

  if (!backupData || typeof backupData !== 'object') {
    throw new Error('Invalid backup payload');
  }
  if (backupData.scope_type !== scopeType || backupData.scope_id !== scopeId) {
    throw new Error('Backup scope mismatch');
  }
  if (!backupData.tables || typeof backupData.tables !== 'object') {
    throw new Error('Invalid backup payload');
  }

  // Restore is a privileged, already-authorized operation. Running it through
  // the limited app role could fail on RLS grants depending on the deployment.
  // The backup scope was verified above, so use the service connection.
  const client = await servicePool.connect();
  let totalInserted = 0;

  try {
    await client.query('BEGIN');

    const generatedByTable = await getGeneratedColumns(client);
    const jsonByTable = await getJsonColumns(client);

    // 2. Get tenantIds
    let tenantIds = [scopeId];
    if (scopeType === 'organization') {
      const r = await client.query(
        `SELECT id FROM tenants WHERE organization_id = $1`,
        [scopeId]
      );
      tenantIds = (r.rows || []).map((t) => t.id);
    }

    // 3. Delete (reverse order)
    const reverseTables = [...TENANT_TABLES].reverse();
    for (const table of reverseTables) {
      if (table === 'users') continue;

      // 🛡️ لا تحذف جدولًا غير موجود في النسخة المستعادة
     if (!Object.prototype.hasOwnProperty.call(backupData.tables || {}, table)) {
       continue;
     }

      let sql, params;
      if (table === 'analytics_visits' && scopeType === 'organization') {
        if (tenantIds.length === 0) {
          sql = `DELETE FROM analytics_visits WHERE organization_id = $1`;
          params = [scopeId];
        } else {
          sql = `DELETE FROM analytics_visits
                 WHERE organization_id = $1 OR tenant_id = ANY($2::text[])`;
          params = [scopeId, tenantIds];
        }
      } else if (ORG_SCOPED_TABLES.includes(table) && scopeType === 'organization') {
        sql = `DELETE FROM ${table} WHERE organization_id = $1`;
        params = [scopeId];
      } else if (scopeType === 'organization') {
        if (tenantIds.length === 0) continue;
        sql = `DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`;
        params = [tenantIds];
      } else {
        sql = `DELETE FROM ${table} WHERE tenant_id = $1`;
        params = [scopeId];
      }
      await client.query(sql, params);
    }

    // 4. Insert (normal order)
    for (const table of TENANT_TABLES) {
      const rows = backupData.tables[table] || [];
      if (rows.length === 0) continue;

      // ─── users: UPSERT ───
      if (table === 'users') {
        for (const row of rows) {
          const fields = Object.keys(row).filter(
            (f) => !generatedColumnsFor(generatedByTable, table).has(f)
          );
          if (fields.length === 0) continue;
          const jsonFields = jsonColumnsFor(jsonByTable, table);
          const values = fields.map((f) =>
            restoreValue(row[f], jsonFields.has(f))
          );
          const placeholders = fields.map((_, i) => `$${i + 1}`).join(', ');
          const updates = fields
            .filter((f) => f !== 'id')
            .map((f) => `${f} = EXCLUDED.${f}`)
            .join(', ');

          await client.query(
            `INSERT INTO users (${fields.join(', ')})
             VALUES (${placeholders})
             ON CONFLICT (id) DO UPDATE SET ${updates}`,
            values
          );
          totalInserted++;
        }
        continue;
      }

      // ─── جداول أخرى: Bulk INSERT ───
      const CHUNK_SIZE = 100;
      const jsonFields = jsonColumnsFor(jsonByTable, table);
      for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
        const chunk = rows.slice(i, i + CHUNK_SIZE);
        const fields = Object.keys(chunk[0]).filter(
          (f) => !generatedColumnsFor(generatedByTable, table).has(f)
        );
        if (fields.length === 0) continue;
        const allValues = [];
        const valueGroups = [];

        for (const row of chunk) {
          const rowPlaceholders = fields.map((f) => {
            allValues.push(restoreValue(row[f], jsonFields.has(f)));
            return `$${allValues.length}`;
          });
          valueGroups.push(`(${rowPlaceholders.join(', ')})`);
        }

        await client.query(
          `INSERT INTO ${table} (${fields.join(', ')})
           VALUES ${valueGroups.join(', ')}
           ON CONFLICT DO NOTHING`,
          allValues
        );
        totalInserted += chunk.length;
      }
    }

    await resetAnalyticsVisitsSequence(client);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return {
    totalInserted,
    totalTables: TENANT_TABLES.length,
    metadata,
  };
}

module.exports = {
  createBackup,
  importBackup,
  restoreBackup,
  TENANT_TABLES,
};
