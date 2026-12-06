// ═══════════════════════════════════════════════
//  Imports
// ═══════════════════════════════════════════════
require('./src/config/env');   // ← التحقق من متغيرات البيئة أولاً
const requestId = require('./src/middleware/requestId');
const errorEnvelope = require('./src/middleware/errorEnvelope');
const rlsContext = require('./src/middleware/rlsContext');
const logger = require('./src/utils/logger');
const { initSentry, captureException, setUser } = require('./src/utils/sentry');
const twoFactorRouter = require('./src/routes/twoFactor');
const syncRouter = require('./src/routes/sync');

const rateLimit = require('express-rate-limit');
const cors = require('cors');                                    // ← أضف
const helmet = require('helmet');

require('dotenv').config();
const express = require('express');
const pool = require('./src/db');

const { initSocket } = require('./src/realtime/socket');
const { optionalAuth } = require('./src/middleware/auth');
const { authLimiter, apiLimiter, signupLimiter } = require('./src/middleware/rateLimit');

const tenantsRouter = require('./src/routes/tenants');
const notificationsRouter = require('./src/routes/notifications');

const dashboardRouter = require('./src/routes/dashboard');
const organizationsRouter = require('./src/routes/organizations');
const productsRouter = require('./src/routes/products');
const categoriesRouter = require('./src/routes/categories');
const companiesRouter = require('./src/routes/companies');
const unitsRouter = require('./src/routes/units');
const loyaltyRouter = require('./src/routes/loyalty');
const customersRouter = require('./src/routes/customers');
const suppliersRouter = require('./src/routes/suppliers');
const salesRepsRouter = require('./src/routes/salesReps');
const salesInvoicesRouter = require('./src/routes/salesInvoices');
const purchaseInvoicesRouter = require('./src/routes/purchaseInvoices');
const returnsRouter = require('./src/routes/returns');
const periodsRouter = require('./src/routes/periods');
const expensesRouter = require('./src/routes/expenses');
const ledgerRouter = require('./src/routes/ledger');
const inventoryValuationRouter = require('./src/routes/inventoryValuation');
const ledgerReportsRouter = require('./src/routes/ledgerReports');
const stockRouter = require('./src/routes/stock');
const invitesRouter = require('./src/routes/invites');
const trialsRouter = require('./src/routes/trials');
const backupRouter = require('./src/routes/backup');
const usersRouter = require('./src/routes/users');
const authRouter = require('./src/routes/auth');
const auditRouter = require('./src/routes/audit');
const genericRouter = require('./src/routes/generic');
const storageRouter = require('./src/routes/storage');
const reportsRouter = require('./src/routes/reports');

const app = express();
initSentry(app);
const PORT = process.env.PORT || 4000;

// ═══════════════════════════════════════════════
//  Trust Proxy
// ═══════════════════════════════════════════════
app.set('trust proxy', 1);

// ═══════════════════════════════════════════════
//  Security Headers (Helmet)
// ═══════════════════════════════════════════════
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// ═══════════════════════════════════════════════
//  CORS محدود
// ═══════════════════════════════════════════════
const ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3000',
  'https://qemma-platform.com',
  'https://app.qemma-platform.com',
  'https://qemma-platform.web.app',
  'https://qc-services.vercel.app',
  'https://qc-services-h7vkcv7f8-math8816.vercel.app',
  process.env.FRONTEND_URL,
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      console.warn(`🚫 CORS blocked: ${origin}`);
      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',      // ← جديد
      'X-Requested-With',     // ← جديد
    ],
    exposedHeaders: ['Idempotency-Key'],
  })
);

// ═══════════════════════════════════════════════
//  Body Parser
// ═══════════════════════════════════════════════
app.use(express.json({ limit: '1mb' }));

app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// ═══════════════════════════════════════════════
//  UUID Validation (params + body)
// ═══════════════════════════════════════════════
const { UUID_PARAMS, uuidParam, validateUuidBody } = require('./src/middleware/validateUuid');

// app.param لكل اسم على حدة (أكثر توافقًا من تمرير مصفوفة)
UUID_PARAMS.forEach((name) => app.param(name, uuidParam));
app.use(validateUuidBody);

// ═══════════════════════════════════════════════
//  Optional Auth
// ═══════════════════════════════════════════════
app.use(optionalAuth);

// ═══════════════════════════════════════════════
//  Request ID + RLS Context + Error Envelope
// ═══════════════════════════════════════════════
app.use(requestId);
app.use(rlsContext);
app.use(errorEnvelope);

// ═══════════════════════════════════════════════
//  Logger
// ═══════════════════════════════════════════════
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.logRequest(req, res, Date.now() - start);
  });
  next();
});

// ═══════════════════════════════════════════════
//  Recovery Rate Limiter
// ═══════════════════════════════════════════════
const recoveryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 3 : 100,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many recovery attempts. Try again later.',
  },
});

// ═══════════════════════════════════════════════
//  Health & DB Check
// ═══════════════════════════════════════════════
app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'qemma-backend', time: new Date().toISOString() });
});

app.get('/db-check', async (_req, res) => {
  const isProd = process.env.NODE_ENV === 'production';

  try {
    const { rows } = await pool.query('SELECT NOW() AS now, current_database() AS db');

    // ✅ في production: لا نكشف اسم قاعدة البيانات
    res.json({
      ok: true,
      database: isProd ? 'connected' : rows[0].db,
      time: rows[0].now,
    });
  } catch (err) {
    // ─── سجّل الخطأ الكامل في Logs فقط ───
    console.error(
      '❌ db-check error:',
      JSON.stringify(err, Object.getOwnPropertyNames(err))
    );

    // ─── في production: رسالة عامة فقط ───
    if (isProd) {
      return res.status(500).json({
        ok: false,
        error: 'database_unavailable',
      });
    }

    // ─── في development: التفاصيل كاملة ───
    res.status(500).json({
      ok: false,
      error: err.message || 'no_message',
      code: err.code || 'no_code',
      detail: err.detail || 'no_detail',
      hint: err.hint || 'no_hint',
      severity: err.severity || 'no_severity',
      name: err.name || 'no_name',
    });
  }
});

// ═══════════════════════════════════════════════
//  Sensitive Limiter (verify / 2fa)
// ═══════════════════════════════════════════════
const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 10 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many verification attempts. Try again later.',
  },
});

// ═══════════════════════════════════════════════
//  Auth Routes (مع Rate Limiters)
// ═══════════════════════════════════════════════
app.use('/auth/v1/token', authLimiter);
app.use('/auth/v1/signup', signupLimiter);
app.use('/auth/v1/recover', recoveryLimiter);
app.use('/auth/v1/verify', sensitiveLimiter);
app.use('/auth/v1/2fa/verify-login', sensitiveLimiter);
// حد مستقل للتسجيل التجريبي: يمنع إنشاء آلاف الحسابات دون تقييد العرض
app.use(
  '/auth/v1/trial-signup',
  rateLimit({
    windowMs: 60 * 60 * 1000,
    max: process.env.NODE_ENV === 'production' ? 20 : 200,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: 'too_many_requests',
      error_description: 'Too many trial signups from this address. Try again later.',
    },
  })
);
app.use('/auth/v1', authRouter);
app.use('/auth/v1/2fa', twoFactorRouter);
app.use('/api/sync', syncRouter);

// ═══════════════════════════════════════════════
//  API Routes (مع API Limiter أولاً)
// ═══════════════════════════════════════════════
app.use('/api', apiLimiter);            // ← قبل كل /api/*
app.use('/api/tenants', tenantsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/storage/v1', apiLimiter);
app.use('/storage/v1', storageRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/organizations', organizationsRouter);
app.use('/api/products', productsRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/companies', companiesRouter);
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
app.use('/api/invites', invitesRouter);
app.use('/api/trials', trialsRouter);
app.use('/api/backup', backupRouter);
app.use('/api/users', usersRouter);
app.use('/api/audit', auditRouter);
app.use('/api/generic', genericRouter);

// ═══════════════════════════════════════════════
//  UUID Validation on mounted routers
//  app.param لا يُطبَّق على الراوترات المركّبة — نسجّله على كل راوتر
// ═══════════════════════════════════════════════
function applyUuidParams(router) {
  if (!router || typeof router.param !== 'function' || !Array.isArray(router.stack)) {
    return;
  }
  UUID_PARAMS.forEach((name) => router.param(name, uuidParam));
  router.stack.forEach((layer) => {
    const handle = layer && layer.handle;
    if (handle && Array.isArray(handle.stack)) applyUuidParams(handle);
  });
}

app._router.stack.forEach((layer) => applyUuidParams(layer && layer.handle));


// ═══════════════════════════════════════════════
//  Root
// ═══════════════════════════════════════════════
app.get('/', (_req, res) => {
  res.json({
    message: 'مرحباً بك في Qemma Backend',
    version: '5.0.0',
    endpoints: [
      'GET    /health',
      'GET    /db-check',
      'POST   /auth/v1/token',
      'POST   /auth/v1/signup',
      'POST   /auth/v1/recover',
      'POST   /auth/v1/verify',
      'POST   /auth/v1/token/refresh',
      'PUT    /auth/v1/user',
      'GET    /api/products',
      'GET    /api/products/rls/list',
      'GET    /api/users',
      'GET    /api/audit',
      'GET    /api/generic',
      'GET    /api/generic/:table',
    ],
  });
});

// ═══════════════════════════════════════════════
//  Error Handler — Business + Internal
// ═══════════════════════════════════════════════
app.use((err, req, res, _next) => {
  // ─── CORS ───
  if (err.message === 'Not allowed by CORS') {
    logger.warn(`CORS blocked: ${req.headers.origin}`);
    return res.status(403).json({ ok: false, error: 'CORS blocked' });
  }

  // ─── Business Errors (4xx) ───
  if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return res.status(err.statusCode).json({
      ok: false,
      error: err.code || 'business_error',
      message: err.message,
      ...(err.details && { details: err.details }),
    });
  }

  // ─── Internal Server Errors (5xx) ───
  captureException(err, { url: req.url, method: req.method, request_id: req.id });
  logger.logError(err, { url: req.url, method: req.method, request_id: req.id });

  // التفاصيل تُحذف تلقائيًا من الرد عبر errorEnvelope إلا إذا فُعّل
  // ALLOW_ERROR_DETAILS=true صراحةً في بيئة تطوير
  const isDev = process.env.NODE_ENV === 'development';
  res.status(err.statusCode || 500).json({
    ok: false,
    error: 'internal_server_error',
    message: 'حدث خطأ داخلي في الخادم',
    ...(isDev && {
      details: err.message,
      stack: err.stack,
    }),
  });
});

// ═══════════════════════════════════════════════
//  Start Server
// ═══════════════════════════════════════════════
const server = app.listen(PORT, () => {
  console.log(`🚀 Server → http://localhost:${PORT}`);
  console.log(`✅ DB Connected: ${new Date().toISOString()}`);
});

// ─── Socket.io ───
const io = initSocket(server);

// ═══════════════════════════════════════════════
//  Graceful Shutdown
//  Render يرسل SIGTERM عند كل نشر — نغلق بلطف
// ═══════════════════════════════════════════════
const { rlsPool } = require('./src/db-rls');
const servicePool = require('./src/db-service');

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`🛑 ${signal} — بدء الإيقاف اللطيف`);

  const forceTimer = setTimeout(() => {
    console.error('⏱️ تجاوز مهلة الإيقاف — خروج قسري');
    process.exit(1);
  }, 15000);
  forceTimer.unref();

  try {
    if (io) {
      io.close();
    }

    await new Promise((resolve) => server.close(resolve));
    console.log('✅ توقّف استقبال الطلبات');

    await Promise.allSettled([
      pool.end(),
      servicePool.end(),
      rlsPool.end(),
    ]);
    console.log('✅ أُغلقت اتصالات قواعد البيانات');
  } catch (err) {
    console.error('❌ خطأ أثناء الإيقاف:', err.message);
  } finally {
    clearTimeout(forceTimer);
    process.exit(0);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
