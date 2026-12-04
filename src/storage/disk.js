// ═══════════════════════════════════════════════
//  src/storage/disk.js
//  Disk Adapter — التخزين المحلي
//  ✅ كل مسار يُحلّ داخل جذر التخزين فقط
// ═══════════════════════════════════════════════

const fs = require('fs');
const path = require('path');

const STORAGE_ROOT = path.resolve(
  process.env.STORAGE_PATH || path.join(__dirname, '../../storage')
);

const BUCKET_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
// اسم مقطع آمن: لا شرطة مائلة، لا رموز نظام ملفات، لا أحرف تحكم
const SEGMENT_RE = /^[^\\/:*?"<>|\u0000-\u001f]+$/;

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function assertBucket(bucket) {
  if (typeof bucket !== 'string' || !BUCKET_RE.test(bucket)) {
    throw badRequest('اسم bucket غير صالح');
  }
}

/**
 * يحوّل (bucket, fileName) إلى مسار مطلق مضمون داخل STORAGE_ROOT
 */
function filePath(bucket, fileName) {
  assertBucket(bucket);

  const segments = String(fileName || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s.length > 0);

  if (segments.length === 0) throw badRequest('اسم ملف غير صالح');

  const safe = [];
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !SEGMENT_RE.test(segment)) {
      throw badRequest('مسار ملف غير صالح');
    }
    safe.push(segment);
  }

  const bucketRoot = path.join(STORAGE_ROOT, bucket);
  const full = path.resolve(bucketRoot, ...safe);

  // ─── الحماية النهائية: يجب أن يبقى المسار داخل الـbucket ───
  if (full !== bucketRoot && !full.startsWith(bucketRoot + path.sep)) {
    throw badRequest('مسار ملف غير صالح');
  }

  return full;
}

// ═══════════════════════════════════════════════
//  Operations
// ═══════════════════════════════════════════════

async function upload(bucket, fileName, buffer) {
  const filepath = filePath(bucket, fileName);
  ensureDir(path.dirname(filepath));
  fs.writeFileSync(filepath, buffer);
  return {
    key: `${bucket}/${fileName}`,
    size: buffer.length,
  };
}

async function download(bucket, fileName) {
  const filepath = filePath(bucket, fileName);
  if (!fs.existsSync(filepath)) {
    const err = new Error('File not found');
    err.statusCode = 404;
    throw err;
  }
  return fs.readFileSync(filepath);
}

async function remove(bucket, fileName) {
  const filepath = filePath(bucket, fileName);
  if (fs.existsSync(filepath)) {
    fs.unlinkSync(filepath);
    return { deleted: true };
  }
  return { deleted: false };
}

async function list(bucket, prefix = '') {
  const dir = filePath(bucket, prefix || '.');
  if (!fs.existsSync(dir)) return [];

  const files = fs.readdirSync(dir, { withFileTypes: true });
  return files
    .filter((f) => f.isFile())
    .map((f) => {
      const filepath = path.join(dir, f.name);
      const stat = fs.statSync(filepath);
      return {
        name: prefix ? `${prefix}/${f.name}` : f.name,
        size: stat.size,
        updated_at: stat.mtime,
      };
    });
}

module.exports = {
  upload,
  download,
  remove,
  list,
  STORAGE_ROOT,
};
