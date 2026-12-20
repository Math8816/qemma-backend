// Integration test for aggregate sidebar visits analytics.
// Run: node tests/analytics-visits.test.js

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'qemma-local-dev-secret';
const baseCfg = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
};
const tempDb = `qemma_visits_test_${Date.now()}_${process.pid}`;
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

    const tenantId = crypto.randomUUID();
    const organizationId = crypto.randomUUID();
    const storeUserId = crypto.randomUUID();
    const ownerUserId = crypto.randomUUID();

    await db.query(
      `INSERT INTO admin_settings (key, value)
       VALUES ('teamRolePermissions', $1)`,
      [JSON.stringify({
        dev_assistant: { visible: ['visits'] },
        support: { visible: [] },
      })]
    );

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
      stdio: 'ignore',
    });
    await waitForHealth(API);

    const req = async (urlPath, opts = {}) => {
      const res = await fetch(API + urlPath, {
        ...opts,
        headers: { ...(opts.headers || {}) },
        signal: AbortSignal.timeout(30000),
      });
      let body = null;
      try {
        body = await res.json();
      } catch {}
      return { status: res.status, body };
    };

    const jsonHeaders = (token) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    });
    const token = (claims) => jwt.sign(claims, JWT_SECRET, { expiresIn: '1h' });

    const storeToken = token({
      sub: storeUserId,
      role: 'store_admin',
      tenant_id: tenantId,
      organization_id: organizationId,
    });
    const ownerToken = token({
      sub: ownerUserId,
      role: 'owner',
      tenant_id: null,
      organization_id: organizationId,
    });
    const developerToken = token({
      sub: crypto.randomUUID(),
      role: 'developer',
    });
    const grantedAdminToken = token({
      sub: crypto.randomUUID(),
      role: 'dev_assistant',
    });
    const deniedAdminToken = token({
      sub: crypto.randomUUID(),
      role: 'support',
    });

    const openStore = () =>
      req('/api/analytics/screen-open', {
        method: 'POST',
        headers: jsonHeaders(storeToken),
        body: JSON.stringify({ screen_key: 'store.sales' }),
      });
    assert.strictEqual((await openStore()).status, 200);
    assert.strictEqual((await openStore()).status, 200);

    let r = await req('/api/analytics/screen-time', {
      method: 'POST',
      headers: jsonHeaders(storeToken),
      body: JSON.stringify({ screen_key: 'store.sales', seconds: 25 }),
    });
    assert.strictEqual(r.status, 200);
    r = await req('/api/analytics/screen-time', {
      method: 'POST',
      headers: jsonHeaders(storeToken),
      body: JSON.stringify({ screen_key: 'store.sales', seconds: 7 }),
    });
    assert.strictEqual(r.status, 200);

    r = await req('/api/analytics/screen-open', {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ screen_key: 'owner.dashboard' }),
    });
    assert.strictEqual(r.status, 200);
    r = await req('/api/analytics/screen-time', {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ screen_key: 'owner.dashboard', seconds: 11 }),
    });
    assert.strictEqual(r.status, 200);

    const storeRow = (
      await db.query(
        `SELECT tenant_id, organization_id, screen_key, open_count, total_seconds
           FROM analytics_visits
          WHERE screen_key = 'store.sales'`
      )
    ).rows[0];
    assert.deepStrictEqual(storeRow, {
      tenant_id: tenantId,
      organization_id: organizationId,
      screen_key: 'store.sales',
      open_count: 2,
      total_seconds: 32,
    });

    const ownerRow = (
      await db.query(
        `SELECT tenant_id, organization_id, screen_key, open_count, total_seconds
           FROM analytics_visits
          WHERE screen_key = 'owner.dashboard'`
      )
    ).rows[0];
    assert.deepStrictEqual(ownerRow, {
      tenant_id: null,
      organization_id: organizationId,
      screen_key: 'owner.dashboard',
      open_count: 1,
      total_seconds: 11,
    });
    console.log('PASS 1: store and owner rows upsert daily with the right scope');

    r = await req('/api/analytics/visits', {
      headers: jsonHeaders(developerToken),
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.data.length, 2);
    const sales = r.body.data.find((row) => row.screen_key === 'store.sales');
    assert.strictEqual(sales.open_count, 2);
    assert.strictEqual(sales.total_seconds, 32);

    r = await req('/api/analytics/visits?portal=owner', {
      headers: jsonHeaders(developerToken),
    });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.data.map((row) => row.screen_key), ['owner.dashboard']);
    console.log('PASS 2: developer reads aggregate stats and portal filtering');

    r = await req('/api/analytics/visits', {
      headers: jsonHeaders(grantedAdminToken),
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));

    r = await req('/api/analytics/visits', {
      headers: jsonHeaders(deniedAdminToken),
    });
    assert.strictEqual(r.status, 403);
    console.log('PASS 3: admin page permission gates the stats endpoint');

    r = await req('/api/analytics/screen-open', {
      method: 'POST',
      headers: jsonHeaders(storeToken),
      body: JSON.stringify({ screen_key: 'store.bad-key' }),
    });
    assert.strictEqual(r.status, 400);

    r = await req('/api/analytics/screen-open', {
      method: 'POST',
      headers: jsonHeaders(token({ sub: crypto.randomUUID(), role: 'owner' })),
      body: JSON.stringify({ screen_key: 'owner.dashboard' }),
    });
    assert.strictEqual(r.status, 400);
    console.log('PASS 4: invalid screen keys and missing scope are rejected');

    await db.end();
    db = null;
    console.log(`ALL PASS (analytics visits) — ${tempDb}`);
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
