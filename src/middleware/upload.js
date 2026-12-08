// ═══════════════════════════════════════════════
//  src/middleware/upload.js
//  Multer — رفع الملفات + فحص المحتوى (magic bytes)
// ═══════════════════════════════════════════════

const multer = require('multer');

// ─── الأنواع المسموحة (بدون SVG) ───
const ALLOWED_MIME = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'application/json',
  'application/zip',
  'text/plain',
];

// ─── فحص المحتوى الفعلي من أول بايتات ───
function sniffType(buffer) {
  if (!buffer || buffer.length < 4) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.slice(0, 6).toString('ascii') === 'GIF87a' ||
      buffer.slice(0, 6).toString('ascii') === 'GIF89a') {
    return 'image/gif';
  }
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
      buffer.slice(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buffer.slice(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  if (buffer[0] === 0x50 && buffer[1] === 0x4b &&
      (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)) {
    return 'application/zip';
  }

  const head = buffer.slice(0, 4096).toString('utf8').trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return 'application/json';
  if (buffer.indexOf(0) === -1) return 'text/plain';

  return null;
}

function validateBuffer(buffer, declaredMime) {
  const actual = sniffType(buffer);
  if (!actual) return { ok: false, actual, reason: 'unknown_content' };
  if (actual !== declaredMime) {
    return { ok: false, actual, reason: `declared=${declaredMime} actual=${actual}` };
  }
  return { ok: true, actual };
}

// ─── فلترة MIME المعلن ───
function fileFilter(_req, file, cb) {
  if (ALLOWED_MIME.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error(`File type not allowed: ${file.mimetype}`));
  }
}

// ─── تخزين في الذاكرة مع فحص المحتوى بعد التجميع ───
const memoryStorage = multer.memoryStorage();

const storage = {
  _handleFile(req, file, cb) {
    memoryStorage._handleFile(req, file, (err, info) => {
      if (err) return cb(err);

      const check = validateBuffer(info.buffer, file.mimetype);
      if (!check.ok) {
        const error = new Error('invalid_file_content');
        error.code = 'INVALID_FILE_CONTENT';
        error.reason = check.reason;
        return cb(error);
      }

      cb(null, info);
    });
  },
  _removeFile: memoryStorage._removeFile.bind(memoryStorage),
};

// ─── Multer ───
const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB
    files: 5,
  },
});

module.exports = { upload, validateBuffer };
