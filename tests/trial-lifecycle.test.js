// ═══════════════════════════════════════════════════════════
//  Trial lifecycle integration test
//  - creates a temporary database + starts server on a free port
//  - covers signup/login/mirror row/operations/expiry/extend/convert/delete/reset/backfill
//
//  Run: node tests/trial-lifecycle.test.js
// ═══════════════════════════════════════════════════════════

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');
const bcrypt = require('bcrypt');

const baseCfg = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
};
const tempDb = `qemma_trial_test_${Date.now()}_${process.pid}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(database) {
  const c = new Client({ ...baseCfg, database });
  await c.connect();
  return c;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function waitForHealth(api) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${api}/health`);
      if (r.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error('Server did not become healthy');
}

(async () => {
  let server = null;
  let db = null;
  let admin = null;
  let tempCreated = false;

  try {
    admin = await connect('postgres');
    await admin.query(`CREATE DATABASE "${tempDb}"`);
    await admin.end();
    admin = null;
    tempCreated = true;

    db = await connect(tempDb);
    await db.query('SET search_path TO public, auth, storage');
    const migrationsDir = path.join(__dirname, '..', 'migrations');
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      await db.query(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    // Developer account for admin endpoints
    const devEmail = 'dev-trial-test@example.test';
    const devPassword = 'DevPass123!';
    const devHash = await bcrypt.hash(devPassword, 10);
    const devId = (
      await db.query(
        `INSERT INTO users (id, email, full_name, role, password_hash, is_active)
         VALUES (gen_random_uuid(), $1, 'Trial Test Dev', 'developer', $2, true)
         RETURNING id`,
        [devEmail, devHash]
      )
    ).rows[0].id;

    const port = await getFreePort();
    const API = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      DB_NAME: tempDb,
      PORT: String(port),
      NODE_ENV: 'development',
      LOG_TO_FILE: 'false',
      ADMIN_AUTO_BACKUP_DISABLED: 'true',
    };
    server = spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname, '..'),
      env,
      stdio: process.env.TRIAL_TEST_DEBUG ? 'inherit' : 'ignore',
    });
    await waitForHealth(API);

    const req = async (urlPath, opts = {}) => {
      const res = await fetch(API + urlPath, {
        ...opts,
        headers: { ...(opts.headers || {}) },
        signal: AbortSignal.timeout(60000),
      });
      let body = null;
      try {
        body = await res.json();
      } catch {}
      return { status: res.status, body };
    };

    const jsonHeaders = (token) => ({
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    });

    // ── 1) Trial signup + mirror users row ──
    const suffix = `${Date.now()}`;
    const trialEmail = `trial-lifecycle-${suffix}@example.test`;
    const fullName = 'Trial Lifecycle Owner';
    const phone = '01012345678';
    const signup = await req('/auth/v1/trial-signup', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        email: trialEmail,
        full_name: fullName,
        phone,
        store_name: 'Lifecycle Store',
        country: 'EG',
      }),
    });
    assert.strictEqual(signup.status, 201, `trial signup failed: ${signup.status} ${JSON.stringify(signup.body)}`);
    const trialId = signup.body.user.id;
    const tenantId = signup.body.user.tenant_id;
    const trialPassword = signup.body.temporary_password;
    assert(trialId && tenantId && trialPassword, 'trial signup response incomplete');

    const trialRow = (
      await db.query('SELECT * FROM trial_signups WHERE id = $1', [trialId])
    ).rows[0];
    assert(trialRow, 'trial_signups row missing');
    assert.strictEqual(trialRow.email, trialEmail);

    const mirror = (
      await db.query('SELECT * FROM users WHERE id = $1', [trialId])
    ).rows[0];
    assert(mirror, 'mirror users row missing');
    assert.strictEqual(mirror.id, trialId);
    assert.strictEqual(mirror.email, trialEmail);
    assert.strictEqual(mirror.role, 'trial_store_admin');
    assert.strictEqual(mirror.tenant_id, tenantId);
    assert.strictEqual(mirror.full_name, fullName);
    assert.strictEqual(mirror.phone, phone);
    assert.strictEqual(mirror.is_active, true);
    assert.strictEqual(mirror.invite_status, 'accepted');
    assert.strictEqual(mirror.password_hash, trialRow.password_hash, 'mirror password hash differs from trial_signups');
    console.log('PASS 1: trial signup creates mirror users row inside same transaction');

    // ── 2) Trial login (trial_signups is auth source) ──
    const loginTrial = async (password) =>
      req('/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ email: trialEmail, password }),
      });
    let login = await loginTrial(trialPassword);
    assert.strictEqual(login.status, 200, `trial login failed: ${JSON.stringify(login.body)}`);
    assert.strictEqual(login.body.user.role, 'trial_store_admin');
    assert.strictEqual(login.body.is_trial, true);
    let trialToken = login.body.access_token;
    assert(trialToken, 'trial access token missing');
    console.log('PASS 2: trial login works from trial_signups');

    // Refresh token path must also verify trial_signups expiry.
    const seedRefresh = 'trial-refresh-' + suffix;
    await db.query(
      `INSERT INTO refresh_tokens (user_id, token, expires_at)
       VALUES ($1, $2, NOW() + interval '1 day')`,
      [trialId, seedRefresh]
    );
    const refreshActive = await req('/auth/v1/token/refresh', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refresh_token: seedRefresh }),
    });
    assert.strictEqual(refreshActive.status, 200, `active trial refresh failed: ${JSON.stringify(refreshActive.body)}`);
    assert.strictEqual(refreshActive.body.user.role, 'trial_store_admin');
    const trialRefreshToken = refreshActive.body.refresh_token;
    assert(trialRefreshToken, 'refreshed trial token missing');

    // ── 3) Stock prerequisites (unit/product/product_units/stock) ──
    const unitId = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    const productId = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    await db.query(
      `INSERT INTO units (id, name, symbol, is_base, conversion_factor, tenant_id)
       VALUES ($1, 'قطعة', 'PCS', true, 1, $2)`,
      [unitId, tenantId]
    );
    await db.query(
      `INSERT INTO products (id, name, tenant_id) VALUES ($1, 'Trial Product', $2)`,
      [productId, tenantId]
    );
    await db.query(
      `INSERT INTO product_units
         (product_id, unit_id, quantity, min_quantity, retail_price, wholesale_price, cost, tenant_id)
       VALUES ($1, $2, 0, 0, 20, 15, 10, $3)`,
      [productId, unitId, tenantId]
    );
    await db.query(
      `INSERT INTO stock (tenant_id, product_id, unit_id, quantity, min_quantity)
       VALUES ($1, $2, $3, 0, 0)`,
      [tenantId, productId, unitId]
    );

    // ── 4) Purchase invoice + expense + sales invoice ──
    const purchase = await req('/api/purchase-invoices/rls', {
      method: 'POST',
      headers: jsonHeaders(trialToken),
      body: JSON.stringify({
        invoice_number: `PUR-${suffix}`,
        supplier_name: 'Lifecycle Supplier',
        paid: 0,
        items: [{ product_id: productId, unit_id: unitId, quantity: 10, cost: 10 }],
      }),
    });
    assert([200, 201].includes(purchase.status), `purchase invoice failed: ${purchase.status} ${JSON.stringify(purchase.body)}`);

    const sales = await req('/api/sales-invoices/rls', {
      method: 'POST',
      headers: jsonHeaders(trialToken),
      body: JSON.stringify({
        invoice_number: `SAL-${suffix}`,
        paid: 50,
        payment_method: 'cash',
        items: [{ product_id: productId, unit_id: unitId, quantity: 1, price: 50 }],
      }),
    });
    assert([200, 201].includes(sales.status), `sales invoice failed: ${sales.status} ${JSON.stringify(sales.body)}`);

    const expense = await req('/api/expenses/rls', {
      method: 'POST',
      headers: jsonHeaders(trialToken),
      body: JSON.stringify({
        description: 'Trial lifecycle expense',
        amount: 30,
        paid_amount: 10,
        payment_method: 'cash',
      }),
    });
    assert([200, 201].includes(expense.status), `expense failed: ${expense.status} ${JSON.stringify(expense.body)}`);

    // دفعة مشتريات بعد أن أصبح في الخزينة رصيد كافٍ (لاختبار created_by في الخزينة)
    const purchase2 = await req('/api/purchase-invoices/rls', {
      method: 'POST',
      headers: jsonHeaders(trialToken),
      body: JSON.stringify({
        invoice_number: `PUR2-${suffix}`,
        supplier_name: 'Lifecycle Supplier',
        paid: 10,
        payment_method: 'cash',
        items: [{ product_id: productId, unit_id: unitId, quantity: 5, cost: 10 }],
      }),
    });
    assert([200, 201].includes(purchase2.status), `second purchase invoice failed: ${purchase2.status} ${JSON.stringify(purchase2.body)}`);

    const salesDb = (
      await db.query(
        'SELECT id, employee_id, employee_name FROM sales_invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1',
        [tenantId]
      )
    ).rows[0];
    assert(salesDb, 'sales invoice row missing');
    assert.strictEqual(salesDb.employee_id, trialId, 'sales_invoices.employee_id must be trial user id');

    const sideEffects = (
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM inventory_log WHERE tenant_id = $1 AND created_by = $2) AS inventory_logs,
           (SELECT count(*)::int FROM treasury_transactions WHERE tenant_id = $1 AND created_by = $2) AS treasury_txns,
           (SELECT count(*)::int FROM audit_log WHERE tenant_id = $1 AND user_id = $2) AS audit_rows,
           (SELECT count(*)::int FROM operating_expense_entries WHERE tenant_id = $1 AND created_by = $2) AS expenses,
           (SELECT count(*)::int FROM purchase_invoices WHERE tenant_id = $1) AS purchases,
           (SELECT count(*)::int FROM sales_invoices WHERE tenant_id = $1) AS sales`,
        [tenantId, trialId]
      )
    ).rows[0];
    assert(sideEffects.inventory_logs >= 3, `inventory_log created_by missing: ${JSON.stringify(sideEffects)}`);
    assert(sideEffects.treasury_txns >= 3, `treasury_transactions created_by missing: ${JSON.stringify(sideEffects)}`);
    assert(sideEffects.audit_rows >= 4, `audit_log user_id missing: ${JSON.stringify(sideEffects)}`);
    assert(sideEffects.expenses >= 1, 'expense row missing');
    assert(sideEffects.purchases >= 2, 'purchase invoices missing');
    assert(sideEffects.sales >= 1, 'sales invoice missing');
    console.log(`PASS 3: purchase + expense + sales work with mirror user (inventory=${sideEffects.inventory_logs}, treasury=${sideEffects.treasury_txns}, audit=${sideEffects.audit_rows})`);

    // ── 5) Password reset updates both users and trial_signups ──
    const resetCode = '654321';
    const resetHash = crypto.createHash('sha256').update(resetCode).digest('hex');
    await db.query(
      `INSERT INTO password_resets (user_id, email, code, expires_at, tenant_id)
       VALUES ($1, $2, $3, NOW() + interval '15 minutes', $4)`,
      [trialId, trialEmail, resetHash, tenantId]
    );
    const verify = await req('/auth/v1/verify', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: trialEmail, code: resetCode }),
    });
    assert.strictEqual(verify.status, 200, `verify failed: ${JSON.stringify(verify.body)}`);
    const newPassword = 'NewTrialPass123!';
    const putPassword = await req('/auth/v1/user', {
      method: 'PUT',
      headers: jsonHeaders(verify.body.access_token),
      body: JSON.stringify({ password: newPassword }),
    });
    assert.strictEqual(putPassword.status, 200, `reset update failed: ${JSON.stringify(putPassword.body)}`);
    const hashes = (
      await db.query(
        `SELECT u.password_hash AS user_hash, t.password_hash AS trial_hash
           FROM users u JOIN trial_signups t ON t.id = u.id
          WHERE u.id = $1`,
        [trialId]
      )
    ).rows[0];
    assert(hashes.user_hash === hashes.trial_hash, 'password reset left users and trial_signups out of sync');
    login = await loginTrial(newPassword);
    assert.strictEqual(login.status, 200, 'login after password reset failed');
    trialToken = login.body.access_token;
    console.log('PASS 4: password reset updates users + trial_signups and login stays on trial password');

    // Self-service password change must also sync trial_signups.
    const changedPassword = 'AnotherTrialPass123!';
    const mePassword = await req('/api/users/me/password', {
      method: 'PUT',
      headers: jsonHeaders(trialToken),
      body: JSON.stringify({ current_password: newPassword, new_password: changedPassword }),
    });
    assert.strictEqual(mePassword.status, 200, `me/password failed: ${JSON.stringify(mePassword.body)}`);
    const hashes2 = (
      await db.query(
        `SELECT u.password_hash AS user_hash, t.password_hash AS trial_hash
           FROM users u JOIN trial_signups t ON t.id = u.id
          WHERE u.id = $1`,
        [trialId]
      )
    ).rows[0];
    assert(
      hashes2.user_hash === hashes2.trial_hash,
      'me/password left users and trial_signups out of sync'
    );

    // ── 6) Expiry blocks login/session but keeps mirror users row ──
    const usersBefore = (
      await db.query('SELECT id, role, tenant_id, password_hash FROM users WHERE id = $1', [trialId])
    ).rows[0];
    await db.query(
      `UPDATE trial_signups SET trial_ends_at = NOW() - interval '1 day' WHERE id = $1`,
      [trialId]
    );
    login = await loginTrial(changedPassword);
    assert.strictEqual(login.status, 403, `expired login should be 403, got ${login.status} ${JSON.stringify(login.body)}`);
    assert.strictEqual(login.body.error, 'trial_expired');
    const sessionExpired = await req('/auth/v1/session', {
      headers: jsonHeaders(trialToken),
    });
    assert.strictEqual(sessionExpired.status, 403, `expired session should be 403, got ${sessionExpired.status}`);
    assert.strictEqual(sessionExpired.body.error, 'trial_expired');
    const userExpired = await req('/auth/v1/user', { headers: jsonHeaders(trialToken) });
    assert.strictEqual(userExpired.status, 403, `expired /user should be 403, got ${userExpired.status}`);
    const expiredRefreshToken = 'trial-refresh-expired-' + suffix;
    await db.query(
      `INSERT INTO refresh_tokens (user_id, token, expires_at)
       VALUES ($1, $2, NOW() + interval '1 day')`,
      [trialId, expiredRefreshToken]
    );
    const refreshExpired = await req('/auth/v1/token/refresh', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ refresh_token: expiredRefreshToken }),
    });
    assert.strictEqual(refreshExpired.status, 403, `expired refresh should be 403, got ${refreshExpired.status}`);
    assert.strictEqual(refreshExpired.body.error, 'trial_expired');
    const mirrorStill = (await db.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [trialId])).rows[0].n;
    assert.strictEqual(mirrorStill, 1, 'expiry must not delete mirror users row');
    console.log('PASS 5: expired trial blocks login/session, mirror row remains');

    // ── 7) Developer login + extension keeps users row unchanged ──
    const devLogin = await req('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: devEmail, password: devPassword }),
    });
    assert.strictEqual(devLogin.status, 200, `developer login failed: ${JSON.stringify(devLogin.body)}`);
    const devToken = devLogin.body.access_token;

    const extend = await req('/api/trials/extend', {
      method: 'POST',
      headers: jsonHeaders(devToken),
      body: JSON.stringify({ email: trialEmail, days: 7 }),
    });
    assert.strictEqual(extend.status, 200, `extend failed: ${JSON.stringify(extend.body)}`);
    const trialAfterExtend = (
      await db.query('SELECT trial_ends_at FROM trial_signups WHERE id = $1', [trialId])
    ).rows[0];
    assert(new Date(trialAfterExtend.trial_ends_at) > new Date(), 'extend did not move trial end into future');
    const usersAfterExtend = (
      await db.query('SELECT id, role, tenant_id, password_hash FROM users WHERE id = $1', [trialId])
    ).rows[0];
    assert.deepStrictEqual(usersAfterExtend, usersBefore, 'extending trial must not change mirror users row');
    login = await loginTrial(changedPassword);
    assert.strictEqual(login.status, 200, 'login after extension failed');
    trialToken = login.body.access_token;
    console.log('PASS 6: extending trial does not alter users row and login works again');

    // ── 8) Convert-trial promotes mirror row and deletes trial_signups ──
    const rejectedConversion = await req('/api/trials/convert', {
      method: 'POST',
      headers: jsonHeaders(devToken),
      body: JSON.stringify({ email: trialEmail, subscriptionPlan: 'premium' }),
    });
    assert.strictEqual(
      rejectedConversion.status,
      400,
      `premium conversion should be rejected: ${JSON.stringify(rejectedConversion.body)}`
    );
    const convert = await req('/api/trials/convert', {
      method: 'POST',
      headers: jsonHeaders(devToken),
      body: JSON.stringify({ email: trialEmail, subscriptionPlan: 'standard_plus' }),
    });
    assert.strictEqual(convert.status, 200, `convert failed: ${JSON.stringify(convert.body)}`);
    assert.strictEqual(convert.body.userId, trialId, 'convert must reuse mirror user id');

    const converted = (
      await db.query('SELECT id, role, tenant_id FROM users WHERE id = $1', [trialId])
    ).rows[0];
    assert.strictEqual(converted.role, 'store_admin', 'mirror user was not promoted to store_admin');
    const trialGone = (await db.query('SELECT count(*)::int AS n FROM trial_signups WHERE id = $1', [trialId])).rows[0].n;
    assert.strictEqual(trialGone, 0, 'trial_signups row was not removed after conversion');
    const tenantPlan = (
      await db.query('SELECT subscription_plan FROM tenants WHERE id = $1', [tenantId])
    ).rows[0].subscription_plan;
    assert.strictEqual(tenantPlan, 'standard_plus', 'tenant plan was not updated');
    const salesStill = (
      await db.query('SELECT count(*)::int AS n FROM sales_invoices WHERE tenant_id = $1', [tenantId])
    ).rows[0].n;
    assert(salesStill >= 1, 'conversion lost store data');

    login = await loginTrial(changedPassword);
    assert.strictEqual(login.status, 200, 'login after conversion failed');
    assert.strictEqual(login.body.user.role, 'store_admin');
    const sessionAfterConvert = await req('/auth/v1/session', {
      headers: jsonHeaders(login.body.access_token),
    });
    assert.strictEqual(sessionAfterConvert.status, 200);
    assert.strictEqual(sessionAfterConvert.body.user.role, 'store_admin');
    console.log('PASS 7: convert-trial promotes mirror user, deletes trial row, preserves store data');

    // ── 9) Delete trial/shop removes users + trial_signups + tokens ──
    const trialEmail2 = `trial-delete-${suffix}@example.test`;
    const signup2 = await req('/auth/v1/trial-signup', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        email: trialEmail2,
        full_name: 'Delete Trial Owner',
        phone: '01099999999',
        store_name: 'Delete Trial Store',
        country: 'EG',
      }),
    });
    assert.strictEqual(signup2.status, 201, `second trial signup failed: ${JSON.stringify(signup2.body)}`);
    const trialId2 = signup2.body.user.id;
    const tenantId2 = signup2.body.user.tenant_id;
    await db.query(
      `INSERT INTO refresh_tokens (user_id, token, expires_at)
       VALUES ($1, $2, NOW() + interval '1 day')`,
      [trialId2, 'delete-trial-refresh-' + suffix]
    );
    await db.query(
      `INSERT INTO password_resets (user_id, email, code, expires_at)
       VALUES ($1, $2, 'delete-trial-reset', NOW() + interval '15 minutes')`,
      [trialId2, trialEmail2]
    );

    const del = await req(`/api/tenants/rls/${tenantId2}?force=1`, {
      method: 'DELETE',
      headers: jsonHeaders(devToken),
    });
    assert.strictEqual(del.status, 200, `tenant delete failed: ${JSON.stringify(del.body)}`);
    const leftovers = (
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM users WHERE id = $1) AS users,
           (SELECT count(*)::int FROM trial_signups WHERE id = $1) AS trials,
           (SELECT count(*)::int FROM tenants WHERE id = $2) AS tenants,
           (SELECT count(*)::int FROM refresh_tokens WHERE user_id = $1) AS refresh_tokens,
           (SELECT count(*)::int FROM password_resets WHERE user_id = $1) AS password_resets`,
        [trialId2, tenantId2]
      )
    ).rows[0];
    assert.deepStrictEqual(leftovers, {
      users: 0,
      trials: 0,
      tenants: 0,
      refresh_tokens: 0,
      password_resets: 0,
    }, `delete left rows: ${JSON.stringify(leftovers)}`);

    const otherAccounts = (
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM users WHERE id = $1) AS converted_user,
           (SELECT count(*)::int FROM users WHERE id = $2 AND role = 'developer') AS developer,
           (SELECT count(*)::int FROM sales_invoices WHERE tenant_id = $3) AS converted_store_invoices`,
        [trialId, devId, tenantId]
      )
    ).rows[0];
    assert.deepStrictEqual(otherAccounts, {
      converted_user: 1,
      developer: 1,
      converted_store_invoices: salesStill,
    }, `delete affected unrelated accounts: ${JSON.stringify(otherAccounts)}`);
    console.log('PASS 8: deleting trial/shop removes mirror users + trial_signups + tokens, leaves other accounts');

    // ── 10) Backfill migration creates mirrors and avoids duplicates ──
    const legacyId = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    const legacyEmail = `legacy-trial-${suffix}@example.test`;
    const legacyHash = await bcrypt.hash('LegacyPass123!', 10);
    await db.query(
      `INSERT INTO trial_signups
         (id, email, full_name, phone, tenant_id, tenant_name,
          trial_started_at, trial_ends_at, role, is_active, password_hash)
       VALUES ($1, $2, 'Legacy Trial', '01000000000', NULL, 'Legacy Store',
               NOW(), NOW() + interval '3 days', 'trial_store_admin', true, $3)`,
      [legacyId, legacyEmail, legacyHash]
    );
    // A trial row whose email already exists in users must not create a duplicate.
    const legacyDupId = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    await db.query(
      `INSERT INTO trial_signups
         (id, email, full_name, trial_started_at, trial_ends_at, role, is_active, password_hash)
       VALUES ($1, $2, 'Duplicate Email Trial', NOW(), NOW() + interval '3 days',
               'trial_store_admin', true, $3)`,
      [legacyDupId, trialEmail, legacyHash]
    );

    const migrationSql = fs.readFileSync(
      path.join(migrationsDir, '011_trial_user_mirror.sql'),
      'utf8'
    );
    await db.query(migrationSql);
    await db.query(migrationSql);

    const legacyMirror = (
      await db.query('SELECT * FROM users WHERE id = $1', [legacyId])
    ).rows[0];
    assert(legacyMirror, 'backfill did not create legacy mirror user');
    assert.strictEqual(legacyMirror.role, 'trial_store_admin');
    assert.strictEqual(legacyMirror.full_name, 'Legacy Trial');
    assert.strictEqual(legacyMirror.invite_status, 'accepted');
    assert.strictEqual(legacyMirror.password_hash, legacyHash);
    const dupMirror = (await db.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [legacyDupId])).rows[0].n;
    assert.strictEqual(dupMirror, 0, 'backfill created a duplicate by email');
    const dupEmailCount = (await db.query('SELECT count(*)::int AS n FROM users WHERE email = $1', [trialEmail])).rows[0].n;
    assert.strictEqual(dupEmailCount, 1, 'backfill duplicated an existing users email');
    const legacyCount = (
      await db.query('SELECT count(*)::int AS n FROM users WHERE email = $1', [legacyEmail])
    ).rows[0].n;
    assert.strictEqual(legacyCount, 1, 'backfill is not idempotent');
    console.log('PASS 9: backfill creates missing mirrors, skips duplicates, and is idempotent');

    await db.end();
    db = null;
    console.log(`ALL PASS (trial lifecycle) — ${tempDb}`);
  } finally {
    if (server) {
      server.kill();
      await Promise.race([new Promise((r) => server.once('exit', r)), sleep(5000)]);
    }
    if (db) await db.end().catch(() => {});
    try {
      admin = await connect('postgres');
      if (tempCreated) {
        await admin.query(`DROP DATABASE IF EXISTS "${tempDb}" WITH (FORCE)`);
      }
      await admin.end();
    } catch (e) {
      console.error('cleanup warning:', e.message);
    }
  }
})().catch((err) => {
  console.error('TEST FAILED:', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});
