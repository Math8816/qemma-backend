// scripts/migrate-files-to-r2.js
// Upload existing local storage.objects files to Cloudflare R2.
// The backups bucket is intentionally excluded; old backups must be deleted,
// not migrated.

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const r2 = require('../src/storage/r2');

async function main() {
  if (!process.env.R2_UPLOAD_BUCKET) {
    throw new Error('R2_UPLOAD_BUCKET is required');
  }

  const db = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  await db.connect();

  const root = path.resolve(
    process.env.STORAGE_PATH || path.join(__dirname, '../storage')
  );

  const { rows } = await db.query(
    `SELECT bucket_id, name
       FROM storage.objects
      WHERE bucket_id <> 'backups'
      ORDER BY bucket_id, name`
  );

  let migrated = 0;
  let missing = 0;
  let failed = 0;

  try {
    for (const row of rows) {
      const localPath = path.resolve(root, row.bucket_id, row.name);
      if (
        localPath !== root &&
        !localPath.startsWith(root + path.sep)
      ) {
        console.error(`Skipping unsafe path for ${row.bucket_id}/${row.name}`);
        failed++;
        continue;
      }

      if (!fs.existsSync(localPath)) {
        console.warn(`Missing local file: ${row.bucket_id}/${row.name}`);
        missing++;
        continue;
      }

      try {
        const buffer = fs.readFileSync(localPath);
        await r2.upload(row.bucket_id, row.name, buffer);
        migrated++;
        console.log(`Uploaded ${row.bucket_id}/${row.name}`);
      } catch (err) {
        failed++;
        console.error(
          `Failed ${row.bucket_id}/${row.name}: ${err.message}`
        );
      }
    }
  } finally {
    await db.end();
  }

  console.log(
    JSON.stringify({ total: rows.length, migrated, missing, failed })
  );
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
