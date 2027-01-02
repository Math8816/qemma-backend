// tests/r2.integration.js
// Local S3-compatible mock + real backup/storage adapters (no real R2 credentials).
// Run: node tests/r2.integration.js

const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
require('dotenv').config();

const objects = new Map();

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));

  if (req.method === 'PUT') {
    const body = await readBody(req);
    objects.set(key, body);
    res.statusCode = 200;
    res.setHeader('ETag', `"${crypto.createHash('md5').update(body).digest('hex')}"`);
    res.end();
    return;
  }

  if (req.method === 'GET') {
    if (!objects.has(key)) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/xml');
      res.end('<Error><Code>NoSuchKey</Code><Message>Not found</Message></Error>');
      return;
    }
    res.statusCode = 200;
    res.end(objects.get(key));
    return;
  }

  if (req.method === 'DELETE') {
    objects.delete(key);
    res.statusCode = 204;
    res.end();
    return;
  }

  res.statusCode = 405;
  res.end();
});

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}`;

  process.env.R2_ENDPOINT = endpoint;
  process.env.R2_ACCESS_KEY_ID = 'test-access';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret';
  process.env.R2_BACKUP_BUCKET = 'test-backups';
  process.env.R2_UPLOAD_BUCKET = 'test-uploads';
  process.env.R2_REGION = 'auto';
  process.env.BACKUP_STORAGE = 'r2';
  process.env.STORAGE_BACKEND = 'r2';

  const backupStorage = require('../src/services/backup');
  const storage = require('../src/storage');

  const id = crypto.randomUUID();
  const scopeId = '00000000-0000-0000-0000-000000000000';
  const tenantBackupId = crypto.randomUUID();
  const tenantScopeId = crypto.randomUUID();
  const data = { test: true, at: new Date().toISOString(), items: [1, 2, 3] };
  let backupSaved = false;
  let tenantBackupSaved = false;

  try {
    const saved = await backupStorage.savePrivileged(
      id,
      'platform',
      scopeId,
      data,
      { tables_count: 1, records_count: 1, version: '2.1' }
    );
    backupSaved = true;
    assert.strictEqual(saved.id, id);
    assert.strictEqual(await backupStorage.exists(id), true);
    assert.ok(
      (await backupStorage.list('platform', scopeId)).some((item) => item.id === id)
    );

    const loaded = await backupStorage.loadPrivileged(id);
    assert.deepStrictEqual(loaded.data, data);
    assert.strictEqual(loaded.metadata.encrypted, true);

    const exported = await backupStorage.exportFile(id);
    assert.ok(exported.length > 0);
    assert.strictEqual(backupStorage.isQbakFile(exported), true);

    const removed = await backupStorage.delete(id);
    assert.strictEqual(removed.deleted, true);
    backupSaved = false;
    assert.strictEqual(await backupStorage.exists(id), false);

    // Store-admin backups use scope_type=tenant and a tenant scope id.
    const tenantData = { store: true, items: [4, 5, 6] };
    const tenantSaved = await backupStorage.savePrivileged(
      tenantBackupId,
      'tenant',
      tenantScopeId,
      tenantData,
      {
        tables_count: 1,
        records_count: 1,
        version: '2.1',
      }
    );
    tenantBackupSaved = true;
    assert.strictEqual(tenantSaved.id, tenantBackupId);
    assert.ok(
      objects.has(
        `test-backups/backups/tenant/${tenantScopeId}/${tenantBackupId}.qbak`
      )
    );
    const tenantLoaded = await backupStorage.loadPrivileged(tenantBackupId);
    assert.deepStrictEqual(tenantLoaded.data, tenantData);
    const tenantRemoved = await backupStorage.delete(tenantBackupId);
    assert.strictEqual(tenantRemoved.deleted, true);
    tenantBackupSaved = false;
    assert.ok(
      objects.has(
        `test-backups/backups/tenant/${tenantScopeId}/${tenantBackupId}.qbak`
      ) === false
    );

    await storage.upload('attachments', 'r2-test.txt', Buffer.from('hello-r2'));
    assert.strictEqual(
      (await storage.download('attachments', 'r2-test.txt')).toString(),
      'hello-r2'
    );
    await storage.remove('attachments', 'r2-test.txt');

    assert.ok(objects.has(`test-backups/backups/platform/${scopeId}/${id}.qbak`) === false);
    assert.ok(objects.has('test-uploads/uploads/attachments/r2-test.txt') === false);

    console.log('R2 integration checks passed');
  } finally {
    if (backupSaved) {
      await backupStorage.delete(id).catch(() => {});
    }
    if (tenantBackupSaved) {
      await backupStorage.delete(tenantBackupId).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  try {
    server.close();
  } catch {}
  process.exit(1);
});
