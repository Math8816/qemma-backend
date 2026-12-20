// ═══════════════════════════════════════════════════════════
//  اختبار استعادة نسخة المنصة (Platform Restore)
//  - ينشئ قاعدة مؤقتة، يطبّق ملفات migrations، ثم يختبر:
//    1) المسار العادي (superuser: SET session_replication_role)
//    2) مسار fallback (عبر forceFallback) مع حذف/إعادة إنشاء FK
//    3) معالجة الأذونات (دور بلا صلاحية DDL ⇒ restore_permission_denied)
//    4) تنظيف orphans + حماية حساب المطور + JSON scalar + generated columns
//
//  التشغيل:  node tests/platform-restore.test.js
// ═══════════════════════════════════════════════════════════

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const baseCfg = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
};
const tempDb = `qemma_restore_test_${Date.now()}_${process.pid}`;

const connect = async (database) => {
  const c = new Client({ ...baseCfg, database });
  await c.connect();
  return c;
};

async function applyAllMigrations(dbName) {
  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const c = await connect(dbName);
  try {
    await c.query('SET search_path TO public, auth, storage');
    for (const file of files) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await c.query(sql);
    }
  } finally {
    await c.end();
  }
}

async function readForeignKeys(c) {
  const { rows } = await c.query(`
    SELECT n.nspname || '.' || c.relname AS table_name, con.conname,
           pg_get_constraintdef(con.oid) AS definition
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE con.contype = 'f' AND n.nspname = 'public'
     ORDER BY 1, 2`);
  return rows;
}

async function readTriggers(c) {
  const { rows } = await c.query(`
    SELECT n.nspname || '.' || c.relname AS table_name, t.tgname, t.tgenabled
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal AND n.nspname = 'public'
     ORDER BY 1, 2`);
  return rows;
}

const same = (a, b, label) => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), label);
};

(async () => {
  let tempCreated = false;
  let servicePool = null;
  let admin = null;
  let fix = null;

  try {
    admin = await connect('postgres');
    await admin.query(`CREATE DATABASE "${tempDb}"`);
    await admin.end();
    admin = null;
    tempCreated = true;
    await applyAllMigrations(tempDb);

    // Switch runtime DB to the temporary database before loading the service.
    process.env.DB_NAME = tempDb;
    delete process.env.DATABASE_URL;

    servicePool = require('../src/db-service');
    const backupStorage = require('../src/services/backup');
    const backupService = require('../src/services/backup/backupService');
    const wipeService = require('../src/services/maintenance/wipeService');
    const { als } = require('../src/db');
    const svc = require('../src/services/maintenance/platformBackupService');

    fix = await connect(tempDb);
    fix.on('error', () => {});

    const org = (
      await fix.query(
        `INSERT INTO organizations (name, plan, max_branches, current_branches, is_active, subscription_status)
         VALUES ('Restore Test Org','enterprise',10,0,true,'active') RETURNING id`
      )
    ).rows[0].id;

    const dev = (
      await fix.query(
        `INSERT INTO users (id, email, full_name, role, is_active)
         VALUES (gen_random_uuid(),'restore-dev@example.test','Restore Dev','developer',true)
         RETURNING id, email`
      )
    ).rows[0];

    const tenant = (
      await fix.query(
        `INSERT INTO tenants (name, email, organization_id, is_active, subscription_plan, subscription_status, subscription_started_at, subscription_expires_at)
         VALUES ('Restore Tenant','restore-tenant@example.test',$1,true,'trial','active',NOW(),NOW()+interval '30 days')
         RETURNING id`,
        [org]
      )
    ).rows[0].id;

    const staff = (
      await fix.query(
        `INSERT INTO users (id, email, full_name, role, tenant_id, organization_id, is_active, invite_status)
         VALUES (gen_random_uuid(),'restore-staff@example.test','Staff','store_admin',$1,$2,true,'accepted')
         RETURNING id`,
        [tenant, org]
      )
    ).rows[0].id;

    // Trial pair: trial_signups + its mirror users row must both survive backup/restore.
    const trialUserId = crypto.randomUUID();
    const trialEmail = 'restore-trial@example.test';
    await fix.query(
      `INSERT INTO trial_signups
         (id, email, full_name, phone, tenant_id, tenant_name,
          trial_started_at, trial_ends_at, role, is_active, password_hash)
       VALUES ($1, $2, 'Restore Trial', '01000000000', $3, 'Restore Tenant',
               NOW(), NOW() + interval '3 days', 'trial_store_admin', true, 'trial-hash')`,
      [trialUserId, trialEmail, tenant]
    );
    await fix.query(
      `INSERT INTO users
         (id, email, full_name, phone, role, tenant_id, password_hash, is_active, invite_status)
       VALUES ($1, $2, 'Restore Trial', '01000000000', 'trial_store_admin', $3, 'trial-hash', true, 'accepted')`,
      [trialUserId, trialEmail, tenant]
    );

    const invoice = (
      await fix.query(
        `INSERT INTO sales_invoices
           (invoice_number, tenant_id, organization_id, employee_id,
            subtotal, discount, tax, total, paid, remaining, status, date)
         VALUES ('RESTORE-INV-1',$1,$2,$3,100,0,14,114,0,114,'pending','2026-12-20')
         RETURNING id`,
        [tenant, org, staff]
      )
    ).rows[0].id;

    await fix.query(
      `INSERT INTO sales_invoice_items
         (invoice_id, product_name, quantity, price, total, tenant_id, organization_id)
       VALUES ($1,'Item',1,100,100,$2,$3)`,
      [invoice, tenant, org]
    );

    await fix.query(
      `INSERT INTO audit_log (id, action, table_name, new_data, old_data)
       VALUES (gen_random_uuid(),'restore_test','restore_test_table', to_jsonb('scalar-string'::text), to_jsonb(123))`
    );

    const expense = (
      await fix.query(
        `INSERT INTO operating_expense_entries (tenant_id, entry_type, description, amount, paid_amount)
         VALUES ($1,'other','Restore expense',100,40) RETURNING id`,
        [tenant]
      )
    ).rows[0].id;

    await fix.query(
      `INSERT INTO two_factor_auth (user_id, secret, enabled)
       VALUES ($1,'TESTSECRET',true)`,
      [dev.id]
    );
    await fix.query(
      `INSERT INTO refresh_tokens (user_id, token, expires_at)
       VALUES ($1,'dev-refresh-token',NOW()+interval '1 day'),
              ($2,'staff-refresh-token',NOW()+interval '1 day')`,
      [dev.id, staff]
    );

    // Aggregate page visits for a store and for its owner organization.
    await fix.query(
      `INSERT INTO analytics_visits
         (tenant_id, organization_id, screen_key, day_date, open_count, total_seconds)
       VALUES
         ($1, $2, 'store.sales', CURRENT_DATE, 4, 95),
         (NULL, $2, 'owner.dashboard', CURRENT_DATE, 2, 40)`,
      [tenant, org]
    );

    // A backup row that must survive the restore (backups is excluded from data).
    await fix.query(
      `INSERT INTO backups (id, scope_type, scope_id, tenant_id, data_compressed, created_by, created_by_email, notes)
       VALUES (gen_random_uuid(),'tenant',$1,$1,'dGVzdA==',$2,$3,'survive-test')`,
      [tenant, dev.id, dev.email]
    );

    // Snapshot all platform tables.
    const tableNames = await svc.getPlatformTables();
    const tables = {};
    const counts = {};
    for (const t of tableNames) {
      const { rows } = await servicePool.query(
        `SELECT * FROM "${String(t).replace(/"/g, '""')}"`
      );
      tables[t] = rows;
      counts[t] = rows.length;
    }
    const payload = {
      scope_type: svc.PLATFORM_SCOPE_TYPE,
      scope_id: svc.PLATFORM_SCOPE_ID,
      backup_date: new Date().toISOString(),
      version: '3.0',
      created_by: dev.id,
      tables,
      counts,
    };

    const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const savedBackupId = crypto.randomUUID();
    await backupStorage.savePrivileged(
      savedBackupId,
      svc.PLATFORM_SCOPE_TYPE,
      svc.PLATFORM_SCOPE_ID,
      payload,
      {
        tenant_id: null,
        organization_id: null,
        tables_count: tableNames.length,
        records_count: totalRecords,
        created_by: dev.id,
        created_by_email: dev.email,
        notes: 'platform-load-test',
        version: '3.0',
      }
    );

    const fksBefore = await readForeignKeys(fix);
    const triggersBefore = await readTriggers(fix);

    const verifyInvariants = async (label) => {
      const fksAfter = await readForeignKeys(fix);
      const trigsAfter = await readTriggers(fix);
      same(fksAfter, fksBefore, `${label}: FK constraints not restored identically`);
      same(trigsAfter, triggersBefore, `${label}: user triggers not restored identically`);

      for (const t of tableNames) {
        const n = (
          await fix.query(`SELECT count(*)::int AS n FROM "${String(t).replace(/"/g, '""')}"`)
        ).rows[0].n;
        const expected = counts[t] + (t === 'audit_log' ? 1 : 0);
        assert.strictEqual(n, expected, `${label}: count mismatch for ${t} (got ${n}, expected ${expected})`);
      }

      const devRow = (
        await fix.query("SELECT id, email, role FROM users WHERE id = $1", [dev.id])
      ).rows[0];
      assert(devRow && devRow.email === dev.email && devRow.role === 'developer', `${label}: developer missing`);

      const trialPair = (
        await fix.query(
          `SELECT u.id, u.role, t.id AS trial_id
             FROM users u JOIN trial_signups t ON t.id = u.id
            WHERE u.email = $1`,
          [trialEmail]
        )
      ).rows[0];
      assert(
        trialPair && trialPair.trial_id === trialUserId && trialPair.role === 'trial_store_admin',
        `${label}: trial_signups/users mirror pair was not restored`
      );

      const jsonRow = (
        await fix.query(
          `SELECT new_data, old_data FROM audit_log
            WHERE action='restore_test' AND table_name='restore_test_table' LIMIT 1`
        )
      ).rows[0];
      assert.strictEqual(jsonRow.new_data, 'scalar-string', `${label}: JSON scalar new_data`);
      assert.strictEqual(Number(jsonRow.old_data), 123, `${label}: JSON scalar old_data`);

      const exp = (
        await fix.query(
          "SELECT remaining, payment_status FROM operating_expense_entries WHERE id = $1",
          [expense]
        )
      ).rows[0];
      assert(exp && Number(exp.remaining) === 60 && exp.payment_status === 'partial', `${label}: generated columns`);

      const backupRow = (
        await fix.query("SELECT id FROM backups WHERE notes='survive-test'")
      ).rows[0];
      assert(backupRow, `${label}: existing backups row was lost`);

      const tfa = (
        await fix.query("SELECT secret FROM two_factor_auth WHERE user_id = $1", [dev.id])
      ).rows[0];
      assert(tfa && tfa.secret === 'TESTSECRET', `${label}: developer 2FA not preserved`);

      const devToken = (
        await fix.query("SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1 AND token='dev-refresh-token'", [dev.id])
      ).rows[0];
      assert.strictEqual(devToken.n, 1, `${label}: developer refresh token not preserved`);

      const staffTokens = (
        await fix.query("SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1", [staff])
      ).rows[0];
      assert.strictEqual(staffTokens.n, 0, `${label}: non-developer refresh tokens were not removed`);
    };

    // ── 1) Normal path (superuser: SET session_replication_role works) ──
    await fix.query(
      "UPDATE tenants SET name = 'Mutated Before Restore' WHERE id = $1",
      [tenant]
    );
    const requestStore = {
      user: { sub: dev.id, role: 'developer' },
      tx: null,
      txPromise: null,
      finalized: false,
    };
    await als.run(requestStore, async () => {
      await svc.restorePlatformBackup(savedBackupId, {
        developerId: dev.id,
        developerEmail: dev.email,
      });
    });
    assert.strictEqual(
      requestStore.tx,
      null,
      'restorePlatformBackup must not open an RLS transaction while loading/restoring'
    );
    const tenantAfter = (
      await fix.query("SELECT name FROM tenants WHERE id = $1", [tenant])
    ).rows[0];
    assert.strictEqual(tenantAfter.name, 'Restore Tenant', 'normal restore did not restore tenant');

    const visitsAfterRestore = (
      await fix.query(
        `SELECT screen_key, tenant_id, organization_id, open_count, total_seconds
           FROM analytics_visits
          ORDER BY screen_key`
      )
    ).rows;
    assert.deepStrictEqual(
      visitsAfterRestore.map((row) => ({
        screen_key: row.screen_key,
        tenant_id: row.tenant_id,
        organization_id: row.organization_id,
        open_count: row.open_count,
        total_seconds: row.total_seconds,
      })),
      [
        {
          screen_key: 'owner.dashboard',
          tenant_id: null,
          organization_id: org,
          open_count: 2,
          total_seconds: 40,
        },
        {
          screen_key: 'store.sales',
          tenant_id: tenant,
          organization_id: org,
          open_count: 4,
          total_seconds: 95,
        },
      ],
      'normal restore did not restore analytics_visits'
    );

    const analyticsSequence = (
      await fix.query('SELECT last_value FROM analytics_visits_id_seq')
    ).rows[0];
    assert(
      Number(analyticsSequence.last_value) >= 3,
      'platform restore did not advance the analytics_visits sequence'
    );

    await verifyInvariants('normal');

    const platformCreated = await svc.createPlatformBackup({
      createdBy: dev.id,
      createdByEmail: dev.email,
      notes: 'create-test',
    });
    assert(platformCreated.totalTables > 0, 'platform backup: no tables');
    assert(platformCreated.totalRecords > 0, 'platform backup: empty snapshot');

    // ── 2) Fallback path + orphans + developer-conflict cleanup ──
    // Create rows not present in the snapshot: tenant/user + backups row
    // referencing them, and a conflicting developer-email user inside snapshot.
    const t2 = (
      await fix.query(
        `INSERT INTO tenants (name, email) VALUES ('Post Snapshot Tenant','post-snapshot@example.test') RETURNING id`
      )
    ).rows[0].id;
    const u2 = (
      await fix.query(
        `INSERT INTO users (id, email, full_name, role, tenant_id, is_active)
         VALUES (gen_random_uuid(),'post-snapshot-user@example.test','Post Snapshot','store_admin',$1,true)
         RETURNING id`,
        [t2]
      )
    ).rows[0].id;
    await fix.query(
      `INSERT INTO backups (id, scope_type, scope_id, tenant_id, data_compressed, created_by, created_by_email, notes)
       VALUES (gen_random_uuid(),'tenant',$1,$1,'dGVzdA==',$2,'post-snapshot@example.test','orphan-after-restore')`,
      [t2, u2]
    );

    const modified = JSON.parse(JSON.stringify(payload));
    const devSnapshotRow = modified.tables.users.find(
      (u) => u.email === dev.email && u.role === 'developer'
    );
    assert(devSnapshotRow, 'developer row missing from snapshot');
    const conflictId = crypto.randomUUID();
    devSnapshotRow.id = conflictId;
    const invRow = modified.tables.sales_invoices.find(
      (i) => i.invoice_number === 'RESTORE-INV-1'
    );
    invRow.employee_id = conflictId;

    {
      const client = await servicePool.connect();
      try {
        await client.query('BEGIN');
        await svc.applyPlatformBackup(client, modified, {
          backupId: 'test-fallback',
          developerId: dev.id,
          developerEmail: dev.email,
          forceFallback: true,
        });
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    }
    await verifyInvariants('fallback');

    const conflictUser = (
      await fix.query("SELECT count(*)::int AS n FROM users WHERE id = $1", [conflictId])
    ).rows[0];
    assert.strictEqual(conflictUser.n, 0, 'conflicting email user should be removed');

    const invAfter = (
      await fix.query(
        "SELECT employee_id FROM sales_invoices WHERE invoice_number='RESTORE-INV-1'"
      )
    ).rows[0];
    assert(invAfter && invAfter.employee_id === null, 'orphan invoice.employee_id was not nulled');

    const orphanBackup = (
      await fix.query(
        `SELECT tenant_id, created_by FROM backups WHERE notes='orphan-after-restore'`
      )
    ).rows[0];
    assert(orphanBackup, 'orphan backup row disappeared');
    assert.strictEqual(orphanBackup.tenant_id, null, 'backup tenant_id not cleaned');
    assert.strictEqual(orphanBackup.created_by, null, 'backup created_by not cleaned');

    const leftoverOrphans = (
      await fix.query(`
        SELECT
          (SELECT count(*)::int FROM backups b
            WHERE (b.tenant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id=b.tenant_id))
               OR (b.organization_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id=b.organization_id))
               OR (b.created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=b.created_by))) AS backup_orphans,
          (SELECT count(*)::int FROM sales_invoices s
            WHERE s.employee_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=s.employee_id)) AS invoice_orphans`)
    ).rows[0];
    assert.strictEqual(leftoverOrphans.backup_orphans, 0, 'backup orphans remain');
    assert.strictEqual(leftoverOrphans.invoice_orphans, 0, 'invoice orphans remain');

    // ── 3) Permission error path (role without table owner / DDL privileges) ──
    {
      const client = await connect(tempDb);
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE qemma_app');
        let failed = null;
        try {
          await svc.applyPlatformBackup(client, payload, {
            backupId: 'test-no-privileges',
            developerId: dev.id,
            developerEmail: dev.email,
          });
        } catch (err) {
          failed = err;
        }
        await client.query('ROLLBACK');
        assert(failed, 'expected permission failure');
        assert.strictEqual(failed.code, 'restore_permission_denied', `unexpected error: ${failed.code} ${failed.message}`);
        assert(/ALTER TABLE|DISABLE\/ENABLE TRIGGER|privileges/i.test(failed.message), 'permission message not clear');
      } finally {
        await client.end();
      }
    }

    // ── 4) Store restore (tenant scope), including idempotency_keys (no id column) ──
    const idemKey = 'store-restore-test-key';
    await fix.query(
      `INSERT INTO idempotency_keys (key, user_id, tenant_id, endpoint)
       VALUES ($1,$2,$3,'POST /api/test')`,
      [idemKey, staff, tenant]
    );

    // FKs between tenant tables must be restored in dependency order:
    // ledger_entries.period_id → accounting_periods.id.
    const periodId = (
      await fix.query(
        `INSERT INTO accounting_periods (tenant_id, organization_id, period_start, period_end)
         VALUES ($1,$2,'2026-12-01','2026-12-31') RETURNING id`,
        [tenant, org]
      )
    ).rows[0].id;
    const ledgerEntryId = (
      await fix.query(
        `INSERT INTO ledger_entries (tenant_id, organization_id, account_type, entry_type, period_id)
         VALUES ($1,$2,'cash','test_entry',$3) RETURNING id`,
        [tenant, org, periodId]
      )
    ).rows[0].id;

    const staffUser = {
      sub: staff,
      email: 'restore-staff@example.test',
      role: 'store_admin',
      tenant_id: tenant,
      organization_id: org,
    };
    const createdStoreBackup = await backupService.createBackup(
      staffUser,
      tenant,
      'tenant'
    );
    const storeBackupId = createdStoreBackup.id;
    assert(
      createdStoreBackup.counts.idempotency_keys >= 1,
      'store backup: idempotency_keys missing from RLS snapshot'
    );
    assert(
      createdStoreBackup.counts.sales_invoices >= 1,
      'store backup: sales_invoices missing from RLS snapshot'
    );
    assert(
      createdStoreBackup.counts.analytics_visits >= 1,
      'store backup: analytics_visits missing from RLS snapshot'
    );

    await fix.query('DELETE FROM idempotency_keys WHERE tenant_id = $1', [tenant]);
    await backupService.restoreBackup({ sub: dev.id }, storeBackupId, tenant, 'tenant');

    const idemRow = (
      await fix.query(
        'SELECT user_id FROM idempotency_keys WHERE tenant_id = $1 AND key = $2',
        [tenant, idemKey]
      )
    ).rows[0];
    assert(idemRow, 'store restore: idempotency_keys row was not restored');
    assert.strictEqual(idemRow.user_id, staff, 'store restore: idempotency_keys.user_id mismatch');

    const invCount = (
      await fix.query('SELECT count(*)::int AS n FROM sales_invoices WHERE tenant_id = $1', [tenant])
    ).rows[0].n;
    assert(invCount >= 1, 'store restore: sales invoice missing');

    const ledgerRestored = (
      await fix.query(
        `SELECT l.period_id, l.account_type
           FROM ledger_entries l
          WHERE l.id = $1`,
        [ledgerEntryId]
      )
    ).rows[0];
    assert(
      ledgerRestored && ledgerRestored.period_id === periodId,
      'store restore: ledger_entries/accounting_periods FK data not restored'
    );

    const storeAnalyticsSequence = (
      await fix.query('SELECT last_value FROM analytics_visits_id_seq')
    ).rows[0];
    assert(
      Number(storeAnalyticsSequence.last_value) >= 3,
      'store restore did not advance the analytics_visits sequence'
    );

    // ── 5) Wipe all data (including tables without tenant FKs) ──
    await fix.query(
      "INSERT INTO regions (name, tenant_id, organization_id) VALUES ('Wipe Audit Region',$1,$2)",
      [tenant, org]
    );
    await fix.query(
      `INSERT INTO analytics_visits
         (tenant_id, organization_id, screen_key, day_date, open_count, total_seconds)
       VALUES ($1, $2, 'store.wipe_check', CURRENT_DATE, 1, 1)`,
      [tenant, org]
    );
    await fix.query('BEGIN');
    try {
      await wipeService.wipeAllData(fix, {
        developerId: dev.id,
        developerEmail: dev.email,
      });
      await fix.query('COMMIT');
    } catch (e) {
      await fix.query('ROLLBACK').catch(() => {});
      throw e;
    }

    const wiped = (
      await fix.query(
        `SELECT
           (SELECT count(*)::int FROM users) AS users,
           (SELECT count(*)::int FROM users WHERE id = $1 AND role = 'developer') AS developer,
           (SELECT count(*)::int FROM tenants) AS tenants,
           (SELECT count(*)::int FROM organizations) AS organizations,
           (SELECT count(*)::int FROM analytics_visits) AS analytics_visits,
           (SELECT count(*)::int FROM regions) AS regions,
           (SELECT count(*)::int FROM audit_log) AS audit_log,
           (SELECT count(*)::int FROM backups WHERE scope_type <> 'platform') AS non_platform_backups,
           (SELECT count(*)::int FROM backups WHERE id = $2) AS platform_backup`,
        [dev.id, savedBackupId]
      )
    ).rows[0];
    assert.strictEqual(wiped.developer, 1, 'wipe: developer missing');
    assert.strictEqual(wiped.users, 1, 'wipe: extra users remain');
    assert.strictEqual(wiped.tenants, 0, 'wipe: tenants remain');
    assert.strictEqual(wiped.organizations, 0, 'wipe: organizations remain');
    assert.strictEqual(wiped.analytics_visits, 0, 'wipe: analytics_visits remain');
    assert.strictEqual(wiped.regions, 0, 'wipe: regions remain');
    assert.strictEqual(wiped.audit_log, 1, 'wipe: audit log should contain one row');
    assert.strictEqual(wiped.non_platform_backups, 0, 'wipe: store backups remain');
    assert.strictEqual(wiped.platform_backup, 1, 'wipe: platform backup was removed');

    const scopedCols = await fix.query(
      `SELECT table_name, string_agg(column_name, ',') AS cols
         FROM information_schema.columns
        WHERE table_schema='public' AND column_name IN ('tenant_id','organization_id')
        GROUP BY table_name`
    );
    for (const row of scopedCols.rows) {
      const cols = row.cols
        .split(',')
        .map((c) => `"${c}" IS NOT NULL`)
        .join(' OR ');
      const n = (
        await fix.query(
          `SELECT count(*)::int AS n
             FROM "${String(row.table_name).replace(/"/g, '""')}"
            WHERE ${cols}`
        )
      ).rows[0].n;
      assert.strictEqual(n, 0, `wipe: residual scoped rows in ${row.table_name}`);
    }

    const dev2fa = (
      await fix.query('SELECT secret FROM two_factor_auth WHERE user_id = $1', [dev.id])
    ).rows[0];
    assert(dev2fa && dev2fa.secret === 'TESTSECRET', 'wipe: developer 2FA missing');
    const devTokens = (
      await fix.query('SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1', [dev.id])
    ).rows[0].n;
    assert.strictEqual(devTokens, 1, 'wipe: developer refresh token missing');

    await fix.end();
    fix = null;

    console.log('PASS 1: normal superuser restore (FKs 127 / triggers / data / JSON / generated)');
    console.log('PASS 2: fallback restore (FK drop+recreate / trigger states / orphan cleanup / dev conflict)');
    console.log('PASS 3: permission-denied error is clear and mapped');
    console.log('PASS 4: store backup + restore (RLS snapshot + idempotency_keys)');
    console.log('PASS 5: wipe all data (no tenant/org rows remain, developer/platform backup preserved)');
    console.log(`PASS: FKs before=${fksBefore.length}, triggers before=${triggersBefore.length}`);
  } finally {
    try {
      if (fix) await fix.end();
    } catch {}
    try {
      if (admin) await admin.end();
    } catch {}
    try {
      if (servicePool) await servicePool.end();
    } catch {}
    try {
      await require('../src/db-rls').rlsPool.end();
    } catch {}
    try {
      const a = await connect('postgres');
      if (tempCreated) {
        await a.query(`DROP DATABASE IF EXISTS "${tempDb}" WITH (FORCE)`);
      }
      await a.end();
    } catch (e) {
      console.error('cleanup warning:', e.message);
    }
  }
})().catch((err) => {
  console.error('TEST FAILED:', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});
