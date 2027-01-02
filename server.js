// ═══════════════════════════════════════════════
//  Qemma Backend — server.js (نسخة منظّفة)
//
//  تحسينات هذه النسخة:
//  ✅ إقلاع "fail‑fast" في الإنتاج للراوترات الحرجة (بدل 503 صامت)
//  ✅ معالجة uncaughtException/unhandledRejection بإيقاف آمن + exit(1)
//  ✅ حماية من اختلاف Express (app._router) + exit عند EADDRINUSE
//  ✅ إزالة استيرادات/تكرارات غير مستخدمة
//  ✅ CORS: دعم FRONTEND_ORIGINS (قائمة مفصولة بفاصلة)
//  ✅ /health أغنى (uptime/version) و/ الجذر لا يكشف القائمة في الإنتاج
// ═══════════════════════════════════════════════

// 1) التحقق من البيئة أولًا (env.js يحمّل dotenv داخليًا)
require('./src/config/env');

const { initSentry, setupSentryErrorHandler, captureException } = require('./src/utils/sentry');
initSentry();

const requestId = require('./src/middleware/requestId');
const errorEnvelope = require('./src/middleware/errorEnvelope');
const rlsContext = require('./src/middleware/rlsContext');
const requestCurrency = require('./src/middleware/requestCurrency');
const logger = require('./src/utils/logger');

const rateLimit = require('express-rate-limit');
const cors = require('cors');
const helmet = require('helmet');
const express = require('express');

const pool = require('./src/db');
const { initSocket } = require('./src/realtime/socket');
const { optionalAuth } = require('./src/middleware/auth');
const { apiLimiter, signupLimiter } = require('./src/middleware/rateLimit');

// ─── إعدادات الإقلاع ───
const IS_PROD = process.env.NODE_ENV === 'production';
const ALLOW_PARTIAL_BOOT = process.env.ALLOW_PARTIAL_BOOT === 'true';

let APP_VERSION = '0.0.0';
try {
  APP_VERSION = require('./package.json').version || APP_VERSION;
} catch {
  /* package.json غير متاح */
}

const app = express();

// مراجع تُستخدم في معالجات الانهيار (قبل تهيئتها قد تكون null)
let serverInstance = null;
let io = null;

// ─── عناوين CORS ───
const DEFAULT_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3000',
  'https://qemma-platform.com',
  'https://app.qemma-platform.com',
  'https://qemma-platform.web.app',
  'https://qc-services.vercel.app',
  'https://stokzi.com',
  'https://www.stokzi.com',
];

const ENV_ORIGINS = String(process.env.FRONTEND_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = Array.from(
  new Set([...DEFAULT_ORIGINS, ...ENV_ORIGINS, process.env.FRONTEND_URL].filter(Boolean))
);

// Vercel creates unique deployment/preview URLs such as:
// https://qc-services-mr9nxx5er-math8816.vercel.app
// Allow those trusted deployment URLs for this project/scope without allowing
// arbitrary vercel.app sites.
const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/qc-services-[a-z0-9-]+-math8816\.vercel\.app$/i,
];

// ═══════════════════════════════════════════════
//  🛡️ تحميل الراوترات
//  - required=true ⇒ في الإنتاج: فشل = إقلاع متوقف (fail‑fast)
//  - required=false ⇒ بديل 503 مع تسجيل واضح
// ═══════════════════════════════════════════════
function placeholderRouter(label) {
  const r = express.Router();
  r.use((_req, res) =>
    res.status(503).json({
      ok: false,
      error: 'module_load_failed',
      module: label,
      message: `الوحدة ${label} لم تُحمَّل — راجع سجل الخادم`,
    })
  );
  return r;
}

function loadRouter(label, modulePath, { required = false } = {}) {
  try {
    const mod = require(modulePath);

    if (typeof mod !== 'function') {
      throw new Error('module.exports ليس Router');
    }

    return mod;
  } catch (err) {
    const fatal = required && IS_PROD && !ALLOW_PARTIAL_BOOT;

    console.error(`❌ require failed: ${label} (${modulePath}) → ${err.message}`);

    if (fatal) {
      // إنتاج: لا نُشغّل خدمة ناقصة الصلاحيات/المسارات
      console.error('🛑 إقلاع متوقف: راوتر حرج لم يُحمَّل في الإنتاج');
      process.exit(1);
    }

    return placeholderRouter(label);
  }
}

// ═══ الصيانة (اختياري) ═══
let maintenance = (_req, _res, next) => next();
try {
  maintenance = require('./src/middleware/maintenance');
} catch (err) {
  console.error('⚠️ maintenance middleware disabled:', err.message);
  if (IS_PROD && !ALLOW_PARTIAL_BOOT) {
    console.error('🛑 maintenance إلزامي في الإنتاج');
    process.exit(1);
  }
}

// ═══ الراوترات ═══
const settingsRouter = loadRouter('settings', './src/routes/settings', { required: true });
const authRouter = loadRouter('auth', './src/routes/auth', { required: true });
const twoFactorRouter = loadRouter('twoFactor', './src/routes/twoFactor');
const syncRouter = loadRouter('sync', './src/routes/sync');

const tenantsRouter = loadRouter('tenants', './src/routes/tenants', { required: true });
const notificationsRouter = loadRouter('notifications', './src/routes/notifications');
const dashboardRouter = loadRouter('dashboard', './src/routes/dashboard');
const organizationsRouter = loadRouter('organizations', './src/routes/organizations', { required: true });
const productsRouter = loadRouter('products', './src/routes/products');
const categoriesRouter = loadRouter('categories', './src/routes/categories');
const companiesRouter = loadRouter('companies', './src/routes/companies');
const regionsRouter = loadRouter('regions', './src/routes/regions');
const unitsRouter = loadRouter('units', './src/routes/units');
const loyaltyRouter = loadRouter('loyalty', './src/routes/loyalty');
const treasuryRouter = loadRouter('treasury', './src/routes/treasury');
const customersRouter = loadRouter('customers', './src/routes/customers');
const suppliersRouter = loadRouter('suppliers', './src/routes/suppliers');
const salesRepsRouter = loadRouter('salesReps', './src/routes/salesReps');
const salesInvoicesRouter = loadRouter('salesInvoices', './src/routes/salesInvoices', { required: true });
const purchaseInvoicesRouter = loadRouter('purchaseInvoices', './src/routes/purchaseInvoices', { required: true });
const returnsRouter = loadRouter('returns', './src/routes/returns', { required: true });
const periodsRouter = loadRouter('periods', './src/routes/periods');
const expensesRouter = loadRouter('expenses', './src/routes/expenses');
const ledgerRouter = loadRouter('ledger', './src/routes/ledger');
const inventoryValuationRouter = loadRouter('inventoryValuation', './src/routes/inventoryValuation');
const ledgerReportsRouter = loadRouter('ledgerReports', './src/routes/ledgerReports');
const stockRouter = loadRouter('stock', './src/routes/stock');
const invitesRouter = loadRouter('invites', './src/routes/invites');
const pharmacyRouter = loadRouter('pharmacy', './src/routes/pharmacy');
const trialsRouter = loadRouter('trials', './src/routes/trials');
const backupRouter = loadRouter('backup', './src/routes/backup');
const usersRouter = loadRouter('users', './src/routes/users');
const auditRouter = loadRouter('audit', './src/routes/audit');
const adminMaintenanceRouter = loadRouter('adminMaintenance', './src/routes/adminMaintenance', { required: true });
const adminDataImportRouter = loadRouter('adminDataImport', './src/routes/adminDataImport');
const genericRouter = loadRouter('generic', './src/routes/generic', { required: true });
const storageRouter = loadRouter('storage', './src/routes/storage');
const reportsRouter = loadRouter('reports', './src/routes/reports');
const analyticsRouter = loadRouter('analytics', './src/routes/analytics');

const PORT = Number(process.env.PORT) || 4000;

// ═══════════════════════════════════════════════
//  Security / Proxy
// ═══════════════════════════════════════════════
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (
        ALLOWED_ORIGINS.includes(origin) ||
        ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin))
      ) {
        return callback(null, true);
      }
      console.warn(`🚫 CORS blocked: ${origin}`);
      const err = new Error('Not allowed by CORS');
      err.statusCode = 403;
      return callback(err);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-Requested-With',
      'sentry-trace',
      'baggage',
    ],
    exposedHeaders: ['Idempotency-Key'],
  })
);

// ═══════════════════════════════════════════════
//  Body Parser
// ═══════════════════════════════════════════════
app.use(express.json({ limit: '1mb', strict: false }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// ═══════════════════════════════════════════════
//  UUID Validation
// ═══════════════════════════════════════════════
const { UUID_PARAMS, uuidParam, validateUuidBody } = require('./src/middleware/validateUuid');

UUID_PARAMS.forEach((name) => app.param(name, uuidParam));
app.use(validateUuidBody);

// ═══════════════════════════════════════════════
//  Auth + Maintenance + RLS + Errors
// ═══════════════════════════════════════════════
app.use(optionalAuth);
app.use(maintenance);
app.use(requestId);
app.use(rlsContext);
app.use(errorEnvelope);
app.use(requestCurrency);

// ═══════════════════════════════════════════════
//  Request Logger
// ═══════════════════════════════════════════════
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => logger.logRequest(req, res, Date.now() - start));
  next();
});

// ═══════════════════════════════════════════════
//  Limiters
// ═══════════════════════════════════════════════
const recoveryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: IS_PROD ? 3 : 100,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many recovery attempts. Try again later.',
  },
});

const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: IS_PROD ? 10 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many verification attempts. Try again later.',
  },
});

const trialSignupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: IS_PROD ? 20 : 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many trial signups from this address. Try again later.',
  },
});

// ═══════════════════════════════════════════════
//  Health
// ═══════════════════════════════════════════════
app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'qemma-backend',
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    time: new Date().toISOString(),
  });
});

app.get('/db-check', async (_req, res) => {
  try {
    const { rows } = await pool.query('SELECT NOW() AS now, current_database() AS db');

    res.json({
      ok: true,
      database: IS_PROD ? 'connected' : rows[0].db,
      time: rows[0].now,
    });
  } catch (err) {
    console.error('❌ db-check error:', err.message);

    if (IS_PROD) {
      return res.status(500).json({ ok: false, error: 'database_unavailable' });
    }

    res.status(500).json({
      ok: false,
      error: err.message || 'no_message',
      code: err.code || 'no_code',
      detail: err.detail || 'no_detail',
      hint: err.hint || 'no_hint',
    });
  }
});

// ═══════════════════════════════════════════════
//  Auth Routes
// ═══════════════════════════════════════════════
app.use('/auth/v1/signup', signupLimiter);
app.use('/auth/v1/recover', recoveryLimiter);
app.use('/auth/v1/verify', sensitiveLimiter);
app.use('/auth/v1/2fa/verify-login', sensitiveLimiter);
app.use('/auth/v1/trial-signup', trialSignupLimiter);
app.use('/auth/v1', authRouter);
app.use('/auth/v1/2fa', twoFactorRouter);
app.use('/api/sync', syncRouter);

// ═══════════════════════════════════════════════
//  API Routes
// ═══════════════════════════════════════════════
app.use('/api', apiLimiter);

app.use('/api/settings', settingsRouter);
app.use('/api/tenants', tenantsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/organizations', organizationsRouter);
app.use('/api/products', productsRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/companies', companiesRouter);
app.use('/api/regions', regionsRouter);
app.use('/api/units', unitsRouter);
app.use('/api/loyalty', loyaltyRouter);
app.use('/api/customers', customersRouter);
app.use('/api/suppliers', suppliersRouter);
app.use('/api/sales-reps', salesRepsRouter);
app.use('/api/returns', returnsRouter);
app.use('/api/sales-invoices', salesInvoicesRouter);
app.use('/api/purchase-invoices', purchaseInvoicesRouter);
app.use('/api/periods', periodsRouter);
app.use('/api/expenses', expensesRouter);
app.use('/api/ledger', ledgerRouter);
app.use('/api/inventory', inventoryValuationRouter);
app.use('/api/ledger/reports', ledgerReportsRouter);
app.use('/api/stock', stockRouter);
app.use('/api/treasury', treasuryRouter);
app.use('/api/invites', invitesRouter);
app.use('/api/pharmacy', pharmacyRouter);
app.use('/api/trials', trialsRouter);
app.use('/api/backup', backupRouter);
app.use('/api/users', usersRouter);
app.use('/api/audit', auditRouter);
app.use('/api/admin/maintenance', adminMaintenanceRouter);
app.use('/api/admin/data-import', adminDataImportRouter);
app.use('/api/generic', genericRouter);

// Storage له limiter مستقل (خارج /api)
app.use('/storage/v1', apiLimiter);
app.use('/storage/v1', storageRouter);

// ═══════════════════════════════════════════════
//  UUID Validation on mounted routers (Express 4)
// ═══════════════════════════════════════════════
function applyUuidParams(router, depth = 0) {
  if (depth > 5) return;
  if (!router || typeof router.param !== 'function' || !Array.isArray(router.stack)) return;

  UUID_PARAMS.forEach((name) => router.param(name, uuidParam));

  router.stack.forEach((layer) => {
    const handle = layer && layer.handle;
    if (handle && Array.isArray(handle.stack)) applyUuidParams(handle, depth + 1);
  });
}

if (app._router?.stack) {
  app._router.stack.forEach((layer) => applyUuidParams(layer && layer.handle));
}

// ═══════════════════════════════════════════════
//  Root
// ═══════════════════════════════════════════════
app.get('/', (_req, res) => {
  const base = { message: 'Stokzi Backend', version: APP_VERSION };

  if (IS_PROD) return res.json(base);

  res.json({
    ...base,
    endpoints: [
      'GET    /health',
      'GET    /db-check',
      'POST   /auth/v1/token',
      'GET    /api/settings',
      'PATCH  /api/settings',
      'GET    /api/settings/public',
    ],
  });
});

// ═══════════════════════════════════════════════
//  Error Handler
// ═══════════════════════════════════════════════
setupSentryErrorHandler(app);

app.use((err, req, res, _next) => {
  if (err.message === 'Not allowed by CORS') {
    logger.warn(`CORS blocked: ${req.headers.origin}`);
    return res.status(403).json({ ok: false, error: 'CORS blocked' });
  }

  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return res.status(err.statusCode).json({
      ok: false,
      error: err.code || 'business_error',
      message: err.message,
      ...(err.details && { details: err.details }),
    });
  }

  logger.logError(err, { url: req.url, method: req.method, request_id: req.id });

  res.status(err.statusCode || 500).json({
    ok: false,
    error: 'internal_server_error',
    message: 'حدث خطأ داخلي في الخادم',
    ...(IS_PROD ? {} : { details: err.message, stack: err.stack }),
  });
});

// ═══════════════════════════════════════════════
//  Start Server
// ═══════════════════════════════════════════════
serverInstance = app.listen(PORT, () => {
  console.log(`🚀 Server → http://localhost:${PORT} (v${APP_VERSION})`);
  console.log('🧩 settings router: mounted');
  console.log(`🛡️  env: ${process.env.NODE_ENV || 'development'}`);

  try {
    require('./src/services/maintenance/platformBackupService').startPlatformBackupScheduler();
  } catch (err) {
    console.error('⚠️ platform auto-backup scheduler failed to start:', err.message);
  }

  try {
    require('./src/services/backup/storeAutoBackupScheduler').startStoreAutoBackupScheduler();
  } catch (err) {
    console.error('⚠️ store auto-backup scheduler failed to start:', err.message);
  }

  try {
    const keySource = require('./src/services/backup').getEncryptionKeySource();
    console.log(
      `🔐 Backup format: .qbak (gzip + AES-256-GCM), key source: ${keySource}`
    );
  } catch (err) {
    console.warn('⚠️ Backup encryption status check failed:', err.message);
  }

  // Periodic cleanup for expired idempotency keys (offline retries can span days).
  const idempotencyCleanup = setInterval(() => {
    pool
      .query('DELETE FROM idempotency_keys WHERE expires_at < NOW()')
      .catch((err) => {
        console.warn('⚠️ idempotency cleanup failed:', err.message);
      });
  }, 60 * 60 * 1000);
  idempotencyCleanup.unref?.();

  // Periodic auth hygiene: expired sessions, revoked refresh tokens, old
  // login-attempt rows. Runs in the background and never blocks requests.
  const authCleanup = setInterval(() => {
    Promise.all([
      pool.query(
        `UPDATE user_sessions
            SET revoked_at = COALESCE(revoked_at, NOW()),
                revoke_reason = COALESCE(revoke_reason, 'expired'),
                updated_at = NOW()
          WHERE absolute_expires_at < NOW() AND revoked_at IS NULL`
      ),
      pool.query(
        `DELETE FROM refresh_tokens
          WHERE expires_at < NOW() - INTERVAL '30 days'`
      ),
      pool.query(
        `DELETE FROM login_attempts
          WHERE last_failed_at < NOW() - INTERVAL '30 days'`
      ),
      pool.query(
        `DELETE FROM user_sessions
          WHERE absolute_expires_at < NOW() - INTERVAL '60 days'`
      ),
    ]).catch((err) => {
      console.warn('⚠️ auth cleanup failed:', err.message);
    });
  }, 60 * 60 * 1000);
  authCleanup.unref?.();

  // Upgrade old gzip(JSON) backups to encrypted .qbak in the background.
  const migrationTimer = setTimeout(async () => {
    try {
      const result = await require('./src/services/backup').encryptLegacyBackups();
      if (result.migrated > 0 || result.failed > 0) {
        console.log(
          `🔐 legacy backups encrypted: ${result.migrated}${
            result.failed ? `, failed: ${result.failed}` : ''
          } (total ${result.total})`
        );
      }
    } catch (err) {
      console.error('⚠️ legacy backup encryption failed:', err.message);
    }
  }, 8000);
  migrationTimer.unref?.();
});

serverInstance.on('error', (err) => {
  console.error('💥 server.listen error:', err.code || '', err.message);

  if (err.code === 'EADDRINUSE') {
    console.error(`⚠️ المنفذ ${PORT} مستخدم — أوقف العملية القديمة أو غيّر PORT`);
    process.exit(1);
  }
});

try {
  io = initSocket(serverInstance);
} catch (err) {
  console.error('⚠️ socket.io disabled:', err.message);
}

// ═══════════════════════════════════════════════
//  Graceful Shutdown
// ═══════════════════════════════════════════════
const { rlsPool } = require('./src/db-rls');
const servicePool = require('./src/db-service');

let shuttingDown = false;

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`🛑 ${signal} — بدء الإيقاف اللطيف`);

  const forceTimer = setTimeout(() => {
    console.error('⏱️ تجاوز مهلة الإيقاف — خروج قسري');
    process.exit(1);
  }, 15000);
  forceTimer.unref();

  try {
    if (io) io.close();

    if (serverInstance) {
      await new Promise((resolve) => serverInstance.close(resolve));
    }
    console.log('✅ توقّف استقبال الطلبات');

    await Promise.allSettled([pool.end(), servicePool.end(), rlsPool.end()]);
    console.log('✅ أُغلقت اتصالات قواعد البيانات');
  } catch (err) {
    console.error('❌ خطأ أثناء الإيقاف:', err.message);
  } finally {
    clearTimeout(forceTimer);
    process.exit(exitCode);
  }
}

// ═══════════════════════════════════════════════
//  Crash Handlers — إيقاف آمن بدل البقاء في حالة غير معروفة
// ═══════════════════════════════════════════════
process.on('uncaughtException', async (err) => {
  console.error('💥 uncaughtException:', err && (err.stack || err));
  try {
    captureException(err, { scope: 'uncaughtException' });
  } catch {
    /* Sentry غير مهيأ */
  }
  await shutdown('uncaughtException', 1);
});

process.on('unhandledRejection', async (reason) => {
  console.error('💥 unhandledRejection:', reason && (reason.stack || reason));
  try {
    captureException(reason instanceof Error ? reason : new Error(String(reason)), {
      scope: 'unhandledRejection',
    });
  } catch {
    /* Sentry غير مهيأ */
  }
  await shutdown('unhandledRejection', 1);
});

process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));
