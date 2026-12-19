// ═══════════════════════════════════════════════════════════
//  💾 Automatic daily backups for paid stores
//  Uses the existing tenant backup service and DB storage adapter.
// ═══════════════════════════════════════════════════════════

const servicePool = require('../../db-service');
const backupService = require('./backupService');
const { withMaintenanceLock } = require('../maintenance/maintenanceLock');

const PAID_PLANS = ['standard', 'standard_plus', 'premium', 'enterprise'];
const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function runDueStoreBackups() {
  return withMaintenanceLock(async () => {
    const developer = (
      await servicePool.query(
        `SELECT id, email
           FROM users
          WHERE role = 'developer'
          ORDER BY created_at
          LIMIT 1`
      )
    ).rows[0];

    if (!developer) {
      return { skipped: true, reason: 'no_developer_account' };
    }

    const { rows } = await servicePool.query(
      `SELECT t.id, t.organization_id,
              (SELECT MAX(b.created_at)
                 FROM backups b
                WHERE b.scope_type = 'tenant'
                  AND b.scope_id = t.id) AS last_backup_at
         FROM tenants t
         LEFT JOIN settings s
           ON s.tenant_id = t.id
          AND s.key = 'auto_backup'
        WHERE t.is_active = true
          AND t.subscription_plan = ANY($1::text[])
          AND LOWER(COALESCE(s.value, 'true')) NOT IN ('false', '0')`,
      [PAID_PLANS]
    );

    const created = [];
    const failed = [];
    const now = Date.now();

    for (const tenant of rows) {
      const last = tenant.last_backup_at ? new Date(tenant.last_backup_at).getTime() : null;
      if (last && now - last < AUTO_BACKUP_INTERVAL_MS) continue;

      const effectiveUser = {
        sub: developer.id,
        email: developer.email,
        role: 'developer',
        tenant_id: tenant.id,
        organization_id: tenant.organization_id || null,
      };

      try {
        const result = await backupService.createBackup(
          effectiveUser,
          tenant.id,
          'tenant',
          { notes: 'automatic', createdByEmail: 'system' }
        );
        created.push({ tenantId: tenant.id, backupId: result.id, records: result.totalRecords });
      } catch (err) {
        console.error(`❌ Auto backup failed for tenant ${tenant.id}:`, err.message);
        failed.push({ tenantId: tenant.id, error: err.message });
      }
    }

    return { skipped: false, created, failed };
  }).catch((err) => {
    if (err.code === 'maintenance_in_progress') {
      return { skipped: true, reason: 'maintenance_in_progress' };
    }
    throw err;
  });
}

function startStoreAutoBackupScheduler(intervalMs = 5 * 60 * 1000) {
  if (process.env.STORE_AUTO_BACKUP_DISABLED === 'true') {
    console.log('⏸️  store auto-backup scheduler disabled');
    return null;
  }

  const tick = async () => {
    try {
      const result = await runDueStoreBackups();
      if (result && result.skipped === false) {
        if (result.created.length > 0) {
          console.log(`💾 automatic store backups created: ${result.created.length}`);
        }
        if (result.failed.length > 0) {
          console.error(`⚠️ automatic store backups failed: ${result.failed.length}`);
        }
      }
    } catch (err) {
      console.error('⚠️ store auto-backup scheduler error:', err.message);
    }
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 15 * 1000).unref?.();
  console.log('⏱️  store auto-backup scheduler started');
  return timer;
}

module.exports = {
  runDueStoreBackups,
  startStoreAutoBackupScheduler,
};
