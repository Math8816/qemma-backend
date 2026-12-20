// ═══════════════════════════════════════════════════════════
//  🛠️ Admin maintenance — destructive platform operations
//  Developer-only. Everything runs through the privileged pool.
// ═══════════════════════════════════════════════════════════

const express = require('express');
const bcrypt = require('bcrypt');
const multer = require('multer');
const servicePool = require('../db-service');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { getPlatformSettings, invalidatePlatformSettingsCache } = require('../services/platformSettings');
const { updateSettings } = require('../services/settings/settingsService');
const { getWipePreview, wipeAllData, WIPE_PHRASES } = require('../services/maintenance/wipeService');
const { withMaintenanceLock } = require('../services/maintenance/maintenanceLock');
const {
  createPlatformBackup,
  importPlatformBackup,
  listPlatformBackups,
  loadPlatformBackup,
  exportPlatformBackup,
  deletePlatformBackup,
  restorePlatformBackup,
} = require('../services/maintenance/platformBackupService');

const router = express.Router();
router.use(optionalAuth, auditMiddleware);

const backupUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 * 1024, files: 1 },
});

function uploadBackupFile(req, res, next) {
  backupUpload.single('file')(req, res, (err) => {
    if (!err) return next();
    return res.status(400).json({
      ok: false,
      error: 'invalid_upload',
      message: err.message,
    });
  });
}

const RESTORE_PHRASES = ['استعادة النسخة الاحتياطية', 'RESTORE BACKUP'];

function matchesPhrase(value, phrases) {
  const text = String(value || '').trim();
  if (!text) return false;
  const upper = text.toUpperCase();
  return phrases.some((phrase) => phrase.toUpperCase() === upper);
}

async function verifyDeveloperPassword(password, passwordHash) {
  if (!passwordHash) return false;

  const raw = String(password || '');
  if (await bcrypt.compare(raw, passwordHash)) return true;

  // Mobile keyboards/password managers sometimes append invisible whitespace
  // or zero-width characters. Try harmless normalizations before rejecting.
  const variants = new Set([
    raw.trim(),
    raw.normalize('NFKC'),
    raw.normalize('NFKC').trim(),
    raw.replace(/[\u200B-\u200D\uFEFF]/g, ''),
    raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim(),
  ]);

  for (const variant of variants) {
    if (variant && variant !== raw && (await bcrypt.compare(variant, passwordHash))) {
      return true;
    }
  }
  return false;
}

function requireDeveloper(req, res) {
  if (!req.user?.sub) {
    res.status(401).json({ ok: false, error: 'authentication_required' });
    return false;
  }
  if (req.user.role !== 'developer') {
    res.status(403).json({
      ok: false,
      error: 'developer_only',
      message: 'This action is available to the developer account only',
    });
    return false;
  }
  return true;
}

function requireDeveloperMiddleware(req, res, next) {
  if (!requireDeveloper(req, res)) return;
  next();
}

async function loadDeveloper(developerId) {
  const { rows } = await servicePool.query(
    `SELECT id, email, role, password_hash
       FROM users
      WHERE id = $1 AND role = 'developer'
      LIMIT 1`,
    [developerId]
  );
  return rows[0] || null;
}

function maintenanceBusy(res, error = 'maintenance_in_progress') {
  return res.status(409).json({
    ok: false,
    error,
    message: 'Another maintenance operation is already running',
  });
}

// ═══════════════════════════════════════════════════════════
//  📊 Wipe
// ═══════════════════════════════════════════════════════════

// GET /api/admin/maintenance/wipe-preview
router.get('/wipe-preview', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    const developer = await loadDeveloper(req.user.sub);
    if (!developer) {
      return res.status(403).json({ ok: false, error: 'developer_only' });
    }

    const counts = await getWipePreview(servicePool, developer.id);
    return res.json({ ok: true, data: { counts, developerEmail: developer.email } });
  } catch (err) {
    console.error('GET /api/admin/maintenance/wipe-preview error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/admin/maintenance/wipe
// body: { confirmation: "مسح جميع البيانات" | "WIPE ALL DATA", password: "..." }
router.post('/wipe', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  const confirmation = String(req.body?.confirmation || '').trim();
  const password = String(req.body?.password || '');

  if (!matchesPhrase(confirmation, WIPE_PHRASES)) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_confirmation',
      message: 'Confirmation phrase does not match',
    });
  }
  if (!password) {
    return res.status(400).json({
      ok: false,
      error: 'password_required',
      message: 'Developer password is required',
    });
  }

  try {
    const developer = await loadDeveloper(req.user.sub);
    if (!developer) {
      return res.status(403).json({ ok: false, error: 'developer_only' });
    }

    const passwordOk = await verifyDeveloperPassword(
      password,
      developer.password_hash
    );
    if (!passwordOk) {
      console.warn('admin maintenance wipe rejected: invalid_password', {
        userId: req.user.sub,
        hadEdgeWhitespace: password !== password.trim(),
        hasZeroWidth: /[\u200B-\u200D\uFEFF]/.test(password),
      });
      return res.status(400).json({
        ok: false,
        error: 'invalid_password',
        message: 'Developer password is incorrect',
      });
    }

    const result = await withMaintenanceLock(async () => {
      // Mandatory safety snapshot: abort the wipe if this fails.
      const backup = await createPlatformBackup({
        createdBy: developer.id,
        createdByEmail: developer.email,
        notes: 'pre-wipe',
      });

      // Never delete data unless the mandatory pre-wipe snapshot is really
      // persisted and visible in the backups list.
      const persisted = (await listPlatformBackups()).some(
        (item) => item.id === backup.id
      );
      if (!persisted) {
        throw new Error('pre-wipe backup was not persisted');
      }
      console.log(`💾 pre-wipe backup created: ${backup.id}`);

      const client = await servicePool.connect();
      let transactionOpen = false;
      try {
        await client.query('BEGIN');
        transactionOpen = true;

        const current = await client.query(
          `SELECT id, email, role FROM users
            WHERE id = $1 AND role = 'developer'
            FOR UPDATE`,
          [developer.id]
        );
        if (current.rows.length === 0) {
          throw Object.assign(new Error('developer_only'), { code: 'developer_only' });
        }

        const counts = await wipeAllData(client, {
          developerId: developer.id,
          developerEmail: developer.email,
          ipAddress: req.ip || req.headers['x-forwarded-for'],
          userAgent: req.headers['user-agent'],
        });

        await client.query('COMMIT');
        transactionOpen = false;
        return { counts, backup };
      } catch (err) {
        if (transactionOpen) {
          await client.query('ROLLBACK').catch(() => {});
        }
        throw err;
      } finally {
        client.release();
      }
    });

    return res.json({
      ok: true,
      data: {
        counts: result.counts,
        backup: {
          id: result.backup.id,
          createdAt: result.backup.createdAt,
          size: result.backup.size,
          sizeCompressed: result.backup.sizeCompressed,
        },
        preserved: {
          developerEmail: developer.email,
          platformSettings: true,
          schema: true,
          preWipeBackup: true,
        },
      },
    });
  } catch (err) {
    if (err.code === 'maintenance_in_progress') {
      return maintenanceBusy(res, 'wipe_in_progress');
    }
    if (err.code === 'developer_only') {
      return res.status(403).json({ ok: false, error: 'developer_only' });
    }
    console.error('POST /api/admin/maintenance/wipe error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════════════════
//  💾 Platform backups (manual, scheduled, pre-wipe)
// ═══════════════════════════════════════════════════════════

// GET /api/admin/maintenance/backups
router.get('/backups', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    const items = await listPlatformBackups();
    return res.json({ ok: true, data: { items, count: items.length } });
  } catch (err) {
    console.error('GET /api/admin/maintenance/backups error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/admin/maintenance/backups
router.post('/backups', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    const developer = await loadDeveloper(req.user.sub);
    if (!developer) {
      return res.status(403).json({ ok: false, error: 'developer_only' });
    }

    const backup = await withMaintenanceLock(() =>
      createPlatformBackup({
        createdBy: developer.id,
        createdByEmail: developer.email,
        notes: 'manual',
      })
    );

    return res.status(201).json({ ok: true, data: backup });
  } catch (err) {
    if (err.code === 'maintenance_in_progress') return maintenanceBusy(res);
    console.error('POST /api/admin/maintenance/backups error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// GET /api/admin/maintenance/backups/:id/download
router.get('/backups/:id/download', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    const file = await exportPlatformBackup(req.params.id);
    res.set('Content-Type', 'application/octet-stream');
    res.set(
      'Content-Disposition',
      `attachment; filename="platform-backup-${req.params.id}.qbak"`
    );
    res.set('X-Backup-Format', 'qbak-aes-256-gcm-gzip');
    return res.send(file);
  } catch (err) {
    if (err.message === 'Backup not found') {
      return res.status(404).json({ ok: false, error: 'backup_not_found' });
    }
    if (err.message === 'Backup scope mismatch') {
      return res.status(404).json({ ok: false, error: 'backup_not_found' });
    }
    console.error('GET /api/admin/maintenance/backups/:id/download error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// DELETE /api/admin/maintenance/backups/:id
// ═══════════════════════════════════════════════════════════
//  POST /api/admin/maintenance/backups/import
//  multipart: file (.qbak), confirmation, password
// ═══════════════════════════════════════════════════════════
router.post(
  '/backups/import',
  requireDeveloperMiddleware,
  uploadBackupFile,
  async (req, res) => {
    const confirmation = String(req.body?.confirmation || '').trim();
    const password = String(req.body?.password || '');

    if (!matchesPhrase(confirmation, RESTORE_PHRASES)) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_confirmation',
        message: 'Restore confirmation phrase does not match',
      });
    }
    if (!password) {
      return res.status(400).json({
        ok: false,
        error: 'password_required',
        message: 'Developer password is required',
      });
    }
    if (!req.file?.buffer) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_file',
        message: 'A .qbak backup file is required',
      });
    }

    try {
      const developer = await loadDeveloper(req.user.sub);
      if (!developer) {
        return res.status(403).json({ ok: false, error: 'developer_only' });
      }

      const passwordOk = await verifyDeveloperPassword(
        password,
        developer.password_hash
      );
      if (!passwordOk) {
        console.warn('admin maintenance import rejected: invalid_password', {
          userId: req.user.sub,
        });
        return res.status(400).json({
          ok: false,
          error: 'invalid_password',
          message: 'Developer password is incorrect',
        });
      }

      const result = await withMaintenanceLock(() =>
        importPlatformBackup(req.file.buffer, {
          developerId: developer.id,
          developerEmail: developer.email,
          ipAddress: req.ip || req.headers['x-forwarded-for'],
          userAgent: req.headers['user-agent'],
        })
      );

      invalidatePlatformSettingsCache();
      return res.json({ ok: true, data: result });
    } catch (err) {
      if (err.code === 'maintenance_in_progress') return maintenanceBusy(res);
      if (err.code === 'restore_permission_denied') {
        return res.status(403).json({
          ok: false,
          error: 'restore_permission_denied',
          message: err.message,
        });
      }
      if (
        err.code === 'invalid_backup_file' ||
        /backup file|decrypt|Unsupported backup/i.test(String(err.message || ''))
      ) {
        return res.status(400).json({
          ok: false,
          error: 'invalid_backup_file',
          message: err.message,
        });
      }
      console.error('POST /api/admin/maintenance/backups/import error:', err.message);
      return res.status(500).json({ ok: false, error: 'internal_server_error' });
    }
  }
);

router.delete('/backups/:id', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    await withMaintenanceLock(() => deletePlatformBackup(req.params.id));
    return res.json({ ok: true });
  } catch (err) {
    if (err.code === 'maintenance_in_progress') return maintenanceBusy(res);
    if (err.message === 'Backup not found') {
      return res.status(404).json({ ok: false, error: 'backup_not_found' });
    }
    console.error('DELETE /api/admin/maintenance/backups/:id error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// POST /api/admin/maintenance/backups/:id/restore
// body: { confirmation: "استعادة النسخة الاحتياطية" | "RESTORE BACKUP", password: "..." }
router.post('/backups/:id/restore', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  const confirmation = String(req.body?.confirmation || '').trim();
  const password = String(req.body?.password || '');
  if (!matchesPhrase(confirmation, RESTORE_PHRASES)) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_confirmation',
      message: 'Restore confirmation phrase does not match',
    });
  }
  if (!password) {
    return res.status(400).json({
      ok: false,
      error: 'password_required',
      message: 'Developer password is required',
    });
  }

  try {
    const developer = await loadDeveloper(req.user.sub);
    if (!developer) {
      return res.status(403).json({ ok: false, error: 'developer_only' });
    }

    const passwordOk = await verifyDeveloperPassword(
      password,
      developer.password_hash
    );
    if (!passwordOk) {
      console.warn('admin maintenance restore rejected: invalid_password', {
        userId: req.user.sub,
      });
      return res.status(400).json({
        ok: false,
        error: 'invalid_password',
        message: 'Developer password is incorrect',
      });
    }

    const result = await withMaintenanceLock(() =>
      restorePlatformBackup(req.params.id, {
        developerId: developer.id,
        developerEmail: developer.email,
        ipAddress: req.ip || req.headers['x-forwarded-for'],
        userAgent: req.headers['user-agent'],
      })
    );

    invalidatePlatformSettingsCache();
    return res.json({
      ok: true,
      data: {
        ...result,
        preserved: {
          developerEmail: developer.email,
          currentDeveloperAccount: true,
        },
      },
    });
  } catch (err) {
    if (err.code === 'maintenance_in_progress') return maintenanceBusy(res);
    if (err.code === 'restore_permission_denied') {
      return res.status(403).json({
        ok: false,
        error: 'restore_permission_denied',
        message: err.message,
      });
    }
    if (err.message === 'Backup not found' || err.message === 'Backup scope mismatch') {
      return res.status(404).json({ ok: false, error: 'backup_not_found' });
    }
    console.error('POST /api/admin/maintenance/backups/:id/restore error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// GET /api/admin/maintenance/backup-settings
router.get('/backup-settings', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    const settings = await getPlatformSettings();
    const backups = await listPlatformBackups();
    return res.json({
      ok: true,
      data: {
        enabled: Boolean(settings.autoBackupEnabled),
        intervalHours: Number(settings.autoBackupIntervalHours) || 24,
        keep: Number(settings.autoBackupKeep) || 10,
        lastBackupAt: backups[0]?.createdAt || backups[0]?.created_at || null,
        count: backups.length,
      },
    });
  } catch (err) {
    console.error('GET /api/admin/maintenance/backup-settings error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// PATCH /api/admin/maintenance/backup-settings
// body: { enabled, intervalHours, keep }
router.patch('/backup-settings', async (req, res) => {
  if (!requireDeveloper(req, res)) return;

  try {
    const patch = {};
    if (req.body?.enabled !== undefined) patch.autoBackupEnabled = req.body.enabled;
    if (req.body?.intervalHours !== undefined) patch.autoBackupIntervalHours = req.body.intervalHours;
    if (req.body?.keep !== undefined) patch.autoBackupKeep = req.body.keep;

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ ok: false, error: 'empty_patch' });
    }

    const data = await updateSettings('platform', patch, {
      user: req.user,
      audit: typeof req.audit === 'function' ? req.audit.bind(req) : null,
    });
    const settings = data?.settings || {};
    return res.json({
      ok: true,
      data: {
        enabled: Boolean(settings.autoBackupEnabled),
        intervalHours: Number(settings.autoBackupIntervalHours) || 24,
        keep: Number(settings.autoBackupKeep) || 10,
      },
    });
  } catch (err) {
    if (err.code === 'maintenance_in_progress') return maintenanceBusy(res);
    console.error('PATCH /api/admin/maintenance/backup-settings error:', err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      error: err.code || 'internal_server_error',
      message: err.message,
    });
  }
});

module.exports = router;
