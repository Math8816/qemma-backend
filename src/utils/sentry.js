// ═══════════════════════════════════════════════
//  src/utils/sentry.js
//  Sentry Error Tracking
// ═══════════════════════════════════════════════

let Sentry = null;
let initialized = false;

try {
  Sentry = require('@sentry/node');
} catch (e) {
  console.warn('⚠️ @sentry/node not installed. Sentry disabled.');
}

function initSentry() {
  if (!Sentry) return false;
  if (process.env.NODE_ENV === 'test') return false;
  if (!process.env.SENTRY_DSN) {
    console.log('ℹ️ SENTRY_DSN not set. Sentry disabled.');
    return false;
  }

  try {
    const rawTraceRate = process.env.SENTRY_TRACES_SAMPLE_RATE;
    const parsedTraceRate = Number(rawTraceRate);
    const tracesSampleRate =
      rawTraceRate !== undefined && rawTraceRate !== '' && Number.isFinite(parsedTraceRate)
        ? parsedTraceRate
        : process.env.NODE_ENV === 'production'
        ? 0.1
        : 1.0;

    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
      release: process.env.SENTRY_RELEASE || process.env.RENDER_GIT_COMMIT || undefined,
      initialScope: {
        tags: { service: 'qemma-backend' },
      },
      enableLogs: true,
      tracesSampleRate,
      beforeSend(event) {
        // تجاهل أخطاء معروفة
        if (event.exception?.values?.[0]?.value?.includes('ResizeObserver')) {
          return null;
        }
        return event;
      },
    });

    initialized = true;
    console.log('✅ Sentry initialized');
    return true;
  } catch (err) {
    console.error('❌ Sentry init error:', err.message);
    return false;
  }
}

function setupSentryErrorHandler(app) {
  if (!initialized || !Sentry || !app) return;
  Sentry.setupExpressErrorHandler(app);
}

function captureException(error, context = {}) {
  if (!initialized || !Sentry) {
    console.error('❌ [ERROR]', error.message, context);
    return;
  }
  Sentry.captureException(error, { extra: context });
}

function captureMessage(message, level = 'info', context = {}) {
  if (!initialized || !Sentry) {
    console.log(`[${level.toUpperCase()}]`, message, context);
    return;
  }
  Sentry.captureMessage(message, { level, extra: context });
}

function setUser(user) {
  if (!initialized || !Sentry) return;
  Sentry.setUser(user ? { id: user.sub, email: user.email } : null);
}

module.exports = {
  initSentry,
  setupSentryErrorHandler,
  captureException,
  captureMessage,
  setUser,
};