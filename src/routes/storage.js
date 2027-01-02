// ═══════════════════════════════════════════════
//  src/routes/storage.js
//  Storage API — رفع/تنزيل/حذف/قائمة + backup
// كل عمليات القراءة/الحذف محمية بالمصادقة والملكية
// ═══════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const { promisify } = require('util');

const pool = require('../db');
const storageAdapter = require('../storage');
const { upload } = require('../middleware/upload');
const { optionalAuth, requireAuth } = require('../middleware/auth');
const { requireRole } = require('../middleware/authz');

const router = express.Router();

// ─── رفع ملف مع أخطاء واضحة (بدل 500) ───
function uploadFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();

    if (err.code === 'INVALID_FILE_CONTENT') {
      return res.status(400).json({
        ok: false,
        error: 'invalid_file_content',
        reason: err.reason,
      });
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ ok: false, error: 'file_too_large' });
    }
    if (String(err.message).startsWith('File type not allowed')) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_file_type',
        message: err.message,
      });
    }
    return res.status(400).json({
      ok: false,
      error: 'upload_error',
      message: err.message,
    });
  });
}
const execAsync = promisify(exec);

const BUCKET_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;

function validBucket(bucket) {
  return typeof bucket === 'string' && BUCKET_RE.test(bucket);
}

async function getBucket(bucket) {
  const { rows } = await pool.query(
    'SELECT id, public, file_size_limit FROM storage.buckets WHERE id = $1',
    [bucket]
  );
  return rows[0] || null;
}

function canAccess(row, req) {
  if (req.user?.role === 'developer') return true;
  return Boolean(req.user?.sub) && row.owner === req.user.sub;
}

// ═══════════════════════════════════════════════
//  GET /storage/v1/buckets
// ═══════════════════════════════════════════════
router.get('/buckets', requireAuth, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, name, public, file_size_limit FROM storage.buckets ORDER BY name'
    );
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error('Storage buckets error:', err.message);
    res.status(500).json({ ok: false, error: 'storage_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /storage/v1/object/:bucket — رفع ملف
// ═══════════════════════════════════════════════
router.post(
  '/object/:bucket',
  requireAuth,
  uploadFile,
  async (req, res) => {
    try {
      const { bucket } = req.params;
      const user = req.user;

      if (!validBucket(bucket)) {
        return res.status(400).json({ ok: false, error: 'invalid_bucket' });
      }

      if (!req.file) {
        return res.status(400).json({ ok: false, error: 'no_file' });
      }

      const bucketRow = await getBucket(bucket);
      if (!bucketRow) {
        return res.status(404).json({ ok: false, error: 'bucket_not_found' });
      }

      if (req.file.size > bucketRow.file_size_limit) {
        return res.status(413).json({ ok: false, error: 'file_too_large' });
      }

      const ext = path.extname(req.file.originalname).slice(0, 16);
      const baseName = path
        .basename(req.file.originalname, ext)
        .replace(/[^\w\u0600-\u06FF.-]+/g, '_')
        .slice(0, 80) || 'file';
      const timestamp = Date.now();
      const randomSuffix = crypto.randomBytes(4).toString('hex');
      const fileName = `${baseName}-${timestamp}-${randomSuffix}${ext}`;

      await storageAdapter.upload(bucket, fileName, req.file.buffer);

      const { rows } = await pool.query(
        `INSERT INTO storage.objects
 (bucket_id, name, owner, size, mime_type, metadata)
 VALUES ($1, $2, $3, $4, $5, $6)
 RETURNING id, bucket_id, name, size, mime_type, created_at`,
        [
          bucket,
          fileName,
          user.sub,
          req.file.size,
          req.file.mimetype,
          JSON.stringify({ original_name: req.file.originalname }),
        ]
      );

      res.status(201).json({
        ok: true,
        data: {
          ...rows[0],
          url: `/storage/v1/object/${bucket}/${fileName}`,
        },
      });
    } catch (err) {
      console.error('Storage upload error:', err.message);
      res.status(err.statusCode || 500).json({ ok: false, error: 'storage_error' });
    }
  }
);

// ═══════════════════════════════════════════════
//  GET /storage/v1/object/:bucket/* — تنزيل
// الملفات في bucket خاص تتطلب ملكية
// ═══════════════════════════════════════════════
router.get('/object/:bucket/*', optionalAuth, async (req, res) => {
  try {
    const { bucket } = req.params;
    const fileName = req.params[0];

    if (!validBucket(bucket)) {
      return res.status(400).json({ ok: false, error: 'invalid_bucket' });
    }

    const bucketRow = await getBucket(bucket);
    if (!bucketRow) {
      return res.status(404).json({ ok: false, error: 'bucket_not_found' });
    }

    // التحقق قبل البحث في قاعدة البيانات حتى لا نكشف وجود الملف
    if (!bucketRow.public && !req.user?.sub) {
      return res.status(401).json({ ok: false, error: 'authentication_required' });
    }

    const { rows } = await pool.query(
      'SELECT id, mime_type, owner FROM storage.objects WHERE bucket_id = $1 AND name = $2',
      [bucket, fileName]
    );

    if (rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'file_not_found' });
    }

    if (!bucketRow.public && !canAccess(rows[0], req)) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }

    const buffer = await storageAdapter.download(bucket, fileName);

    res.set('Content-Type', rows[0].mime_type || 'application/octet-stream');
    res.set('Cache-Control', bucketRow.public ? 'public, max-age=3600' : 'private, max-age=60');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    const status = err.statusCode === 400 ? 400 : 404;
    res.status(status).json({ ok: false, error: err.statusCode === 400 ? 'invalid_path' : 'file_not_found' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /storage/v1/object/:bucket/* — حذف
// يتحقق من السجل ومن الملكية قبل لمس القرص
// ═══════════════════════════════════════════════
router.delete('/object/:bucket/*', requireAuth, async (req, res) => {
  try {
    const { bucket } = req.params;
    const fileName = req.params[0];

    if (!validBucket(bucket)) {
      return res.status(400).json({ ok: false, error: 'invalid_bucket' });
    }

    const { rows } = await pool.query(
      'SELECT id, owner FROM storage.objects WHERE bucket_id = $1 AND name = $2',
      [bucket, fileName]
    );

    if (rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'file_not_found' });
    }

    if (!canAccess(rows[0], req)) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }

    await storageAdapter.remove(bucket, fileName);
    await pool.query('DELETE FROM storage.objects WHERE id = $1', [rows[0].id]);

    res.json({ ok: true, message: 'File deleted' });
  } catch (err) {
    console.error('Storage delete error:', err.message);
    res.status(err.statusCode || 500).json({ ok: false, error: 'storage_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /storage/v1/list/:bucket — قائمة
// ═══════════════════════════════════════════════
router.get('/list/:bucket', requireAuth, async (req, res) => {
  try {
    const { bucket } = req.params;
    if (!validBucket(bucket)) {
      return res.status(400).json({ ok: false, error: 'invalid_bucket' });
    }

    const bucketRow = await getBucket(bucket);
    if (!bucketRow) {
      return res.status(404).json({ ok: false, error: 'bucket_not_found' });
    }

    const prefix = typeof req.query.prefix === 'string' ? req.query.prefix : '';
    const isDev = req.user.role === 'developer';

    const { rows } = await pool.query(
      `SELECT id, name, size, mime_type, owner, created_at
 FROM storage.objects
 WHERE bucket_id = $1
 AND name LIKE $2
 AND ($3::boolean OR owner = $4)
 ORDER BY created_at DESC
 LIMIT 100`,
      [bucket, `${prefix}%`, isDev, req.user.sub]
    );

    res.json({
      ok: true,
      bucket,
      count: rows.length,
      data: rows.map((r) => ({
        ...r,
        url: `/storage/v1/object/${bucket}/${r.name}`,
      })),
    });
  } catch (err) {
    console.error('Storage list error:', err.message);
    res.status(500).json({ ok: false, error: 'storage_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /storage/v1/backup/create
// developer فقط — ويكتب على قرص الخادم
//  (على منصات ذات قرص مؤقت مثل Render تُفقد الملفات عند النشر)
// ═══════════════════════════════════════════════
router.post('/backup/create', requireAuth, requireRole('developer'), async (req, res) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stokzi-backup-'));

  try {
    const PG_DUMP =
      process.env.PG_DUMP_PATH ||
      'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `stokzi-${timestamp}.sql`;
    const tmpPath = path.join(tempDir, fileName);

    const cmd = `"${PG_DUMP}" -U${process.env.DB_USER}-h${process.env.DB_HOST}-p${process.env.DB_PORT}-d${process.env.DB_NAME}-f "${tmpPath}" --no-owner --no-privileges`;

    await execAsync(cmd, {
      env: { ...process.env, PGPASSWORD: process.env.DB_PASSWORD },
      maxBuffer: 1024 * 1024 * 100,
    });

    const buffer = fs.readFileSync(tmpPath);
    const result = await storageAdapter.upload('backups', fileName, buffer);

    try {
      const { rows } = await pool.query(
        `INSERT INTO storage.objects
   (bucket_id, name, owner, size, mime_type, metadata)
   VALUES ($1, $2, $3, $4, $5, $6)
   RETURNING id, name, size, created_at`,
        [
          'backups',
          fileName,
          req.user.sub,
          buffer.length,
          'application/sql',
          JSON.stringify({
            type: 'database_backup',
            storage_backend: process.env.STORAGE_BACKEND || 'disk',
            storage_key: result?.key || null,
          }),
        ]
      );

      res.status(201).json({ ok: true, data: rows[0] });
    } catch (err) {
      await storageAdapter.remove('backups', fileName).catch(() => {});
      throw err;
    }
  } catch (err) {
    console.error('Backup create error:', err.message);
    res.status(500).json({ ok: false, error: 'backup_failed' });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

module.exports = router;
