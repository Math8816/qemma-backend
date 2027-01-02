# Cloudflare R2 — Backups & Uploaded Files

## What is implemented

- `src/storage/r2Client.js` — shared S3-compatible R2 client.
- `src/services/backup/adapters/s3.adapter.js` — backup bytes in R2, metadata/ownership/retention in PostgreSQL.
- `BACKUP_STORAGE=r2` (or `s3`) selects the object-storage adapter.
- `src/storage/r2.js` — uploaded files in R2 with keys `uploads/<logical-bucket>/<file>`.
- `STORAGE_BACKEND=r2` (or `s3`) selects the R2 upload adapter.
- `030_r2_backup_storage.sql` adds backup storage metadata columns.
- Old test backups are deleted instead of migrated.

Backup bytes stay encrypted as `.qbak` (gzip + AES-256-GCM).  
`BACKUP_ENCRYPTION_KEY` must remain unchanged and must not be stored in R2.

## Cloudflare setup

### 1. Create two private buckets

- `stokzi-backups` — backup `.qbak` files.
- `stokzi-uploads` — user uploaded files.

Do not enable public access or R2.dev for either bucket.

### 2. Create an R2 API token

Create an R2 API token with Object Read & Write access limited to the two buckets.  
Use that token's Access Key ID and Secret Access Key.  
Do not use the Cloudflare Global API Key.

### 3. Add Render environment variables

```env
R2_ACCOUNT_ID=<cloudflare-account-id>
R2_ACCESS_KEY_ID=<r2-access-key-id>
R2_SECRET_ACCESS_KEY=<r2-secret-access-key>
R2_ENDPOINT=https://<cloudflare-account-id>.r2.cloudflarestorage.com

R2_BACKUP_BUCKET=stokzi-backups
R2_UPLOAD_BUCKET=stokzi-uploads
R2_REGION=auto

BACKUP_STORAGE=r2
STORAGE_BACKEND=r2
```

Optional prefixes:

```env
R2_BACKUP_PREFIX=backups
R2_UPLOAD_PREFIX=uploads
```

The existing `S3_*` variables are supported as fallbacks:

```env
S3_ENDPOINT=
S3_REGION=auto
S3_ACCESS_KEY=
S3_SECRET_KEY=
S3_BUCKET=
```

Do not switch `BACKUP_STORAGE` or `STORAGE_BACKEND` to `r2` until the adapter has validated credentials and buckets. Invalid config fails fast at startup.

### 4. Apply migration

```bash
npm run migrate
```

`030_r2_backup_storage.sql` must be applied before using the R2 adapter.

## Remove the old test backups

Local test data has already been deleted. On the production Neon database, after migration:

```sql
DELETE FROM backups;
DELETE FROM storage.objects WHERE bucket_id = 'backups';
```

This removes old database-backed backup rows and manual SQL dump metadata.  
It does **not** delete files in the R2 `backups` prefix; if any test objects were already uploaded there, remove that prefix from the R2 bucket.

The application does not migrate existing DB backups to R2.

## Migrate existing uploaded files

Only non-backup local files are migrated:

```bash
npm run migrate:files:r2
```

This uploads files that exist under `STORAGE_PATH` and are registered in `storage.objects`, excluding the `backups` bucket. Missing local files are reported and skipped. The script does not delete local files.

## Verification

```bash
npm run test:r2
```

The test uses a local S3-compatible mock and verifies:
- backup upload, metadata, load, export, delete;
- backup cleanup path;
- upload file put/get/delete;
- R2 key layout.

After production configuration, also test from the app:
1. Create a backup.
2. Download it.
3. Restore it on a staging/test scope.
4. Upload a file and download it.
5. Delete the file.

## Recommended R2 lifecycle

- `stokzi-backups`: keep the last 10-30 backup objects; delete older objects.
- `stokzi-uploads`: no expiry; enable versioning if accidental deletion/ransomware protection is required.
- Keep separate API tokens for backup and upload jobs where practical.
- R2 Standard free tier: 10 GB-month storage, 1M Class A and 10M Class B operations per month; egress is free.
