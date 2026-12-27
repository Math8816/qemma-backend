// Developer/Admin data onboarding endpoints (phase 1 master data).
// Auth: developer, dev_assistant, support. Auditor and tenant roles are denied.

const express = require('express');
const path = require('path');
const multer = require('multer');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const {
  ImportError,
  getImportMeta,
  listTenants,
  importMasterData,
} = require('../services/dataImportService');

const router = express.Router();
router.use(optionalAuth, auditMiddleware);

const ALLOWED_ROLES = ['developer', 'dev_assistant', 'support'];
const ALLOWED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];

function requireImportRole(req, res, next) {
  if (!req.user?.sub) {
    return res.status(401).json({ ok: false, error: 'authentication_required' });
  }
  if (!ALLOWED_ROLES.includes(req.user.role)) {
    return res.status(403).json({
      ok: false,
      error: 'forbidden',
      message: 'Data onboarding is available to developer, dev_assistant and support only',
    });
  }
  next();
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      cb(new Error('Only .xlsx, .xls and .csv files are allowed'));
      return;
    }
    cb(null, true);
  },
});

function uploadSingleFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        ok: false,
        error: 'file_too_large',
        message: 'Maximum file size is 5 MB',
      });
    }
    return res.status(400).json({
      ok: false,
      error: 'invalid_upload',
      message: err.message,
    });
  });
}

function sendError(res, err) {
  if (err instanceof ImportError) {
    return res.status(err.status || 400).json({
      ok: false,
      error: err.code,
      message: err.message,
      errors: err.errors || [],
      stats: err.stats || null,
    });
  }

  // Expected file/table-shape failures are client errors and must not be sent
  // to Sentry as unhandled exceptions.
  if (err.code === '23505' || err.code === '23503' || err.code === '23502' || err.code === '22P02') {
    return res.status(400).json({
      ok: false,
      error: 'invalid_data',
      message: 'The file contains data that does not match the target database',
      errors: [{ message: err.message }],
    });
  }

  console.error('admin data import error:', err);
  return res.status(500).json({
    ok: false,
    error: 'internal_server_error',
    message: 'The import could not be completed',
  });
}

function getTenantId(req) {
  return String(req.body?.tenant_id || req.query?.tenant_id || '').trim();
}

router.use(requireImportRole);

router.get('/meta', async (_req, res, next) => {
  try {
    res.json({ ok: true, data: await getImportMeta() });
  } catch (err) {
    next(err);
  }
});

router.get('/tenants', async (req, res, next) => {
  try {
    const data = await listTenants({ search: req.query.search, limit: req.query.limit });
    res.json({ ok: true, data });
  } catch (err) {
    next(err);
  }
});

async function runImport(req, res, dryRun) {
  try {
    const tenantId = getTenantId(req);
    const type = String(req.body?.type || req.query?.type || '').trim();
    const mode = String(req.body?.mode || req.query?.mode || 'strict').trim();
    if (!req.file) {
      throw new ImportError('file_required', 'Choose an .xlsx, .xls or .csv file');
    }

    const data = await importMasterData({
      tenantId,
      type,
      mode,
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      userId: req.user?.sub,
      userEmail: req.user?.email,
      ipAddress: req.ip || req.headers['x-forwarded-for'],
      userAgent: req.headers['user-agent'],
      dryRun,
    });
    res.json({ ok: true, data });
  } catch (err) {
    sendError(res, err);
  }
}

router.post('/preview', uploadSingleFile, (req, res) => runImport(req, res, true));
router.post('/execute', uploadSingleFile, (req, res) => runImport(req, res, false));

router.use((err, _req, res, _next) => {
  sendError(res, err);
});

module.exports = router;
