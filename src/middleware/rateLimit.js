// ═══════════════════════════════════════════════
//  src/middleware/rateLimit.js
//  Rate Limiting — نسخة إنتاجية
//
//  المشكلة السابقة: 100 طلب/دقيقة لكل IP ⇒ لوحات المطوّر
//  (استعلامات متوازية كثيرة) تُصاب بـ429 خلال دقائق.
//
//  الحل:
// مفتاح لكل مستخدم (sub) بدل IP ⇒ المستخدمون خلف NAT لا يتنافسون
// حدود متدرجة حسب الدور (مطوّر > إدارة > مستخدم عادي)
// أسماء المتغيرات متوافقة مع express-rate-limit v7/v8
// IPv6 آمن عبر ipKeyGenerator إن توفّرت
// ═══════════════════════════════════════════════

const rateLimit = require('express-rate-limit');

// ipKeyGenerator متاحة في v8؛ نتحمّل غيابها
let ipKeyGenerator = null;
try {
  ({ ipKeyGenerator } = require('express-rate-limit'));
} catch {
  /* إصدار أقدم */
}

const keyByUserOrIp = (req) => {
  const sub = req.user?.sub;
  if (sub) return `user:${sub}`;

  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `ip:${ipKeyGenerator ? ipKeyGenerator(ip) : ip}`;
};

// ─── API عام: حدود متدرجة ───
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  keyGenerator: keyByUserOrIp,

  limit: (req) => {
    const role = req.user?.role;

    if (role === 'developer') return 3000;          // لوحة المطوّر: استعلامات كثيفة
    if (['owner', 'org_admin'].includes(role)) return 900;
    if (['store_admin', 'store_manager'].includes(role)) return 600;
    return 150;                                     // زائر/موظف
  },

  message: {
    ok: false,
    error: 'too_many_requests',
    error_description: 'طلبات كثيرة. الرجاء المحاولة بعد قليل.',
  },
});

// ─── Auth: 15 دقيقة ───
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 100 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  keyGenerator: keyByUserOrIp,
  message: {
    error: 'too_many_requests',
    error_description: 'محاولات دخول كثيرة. حاول لاحقًا.',
  },
});

const ipKey = (req) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `ip:${ipKeyGenerator ? ipKeyGenerator(ip) : ip}`;
};

// Login: a broad per-IP ceiling plus a stricter per-IP+email ceiling.
const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 30 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  keyGenerator: ipKey,
  message: {
    error: 'too_many_requests',
    error_description: 'محاولات دخول كثيرة من نفس الشبكة. حاول لاحقًا.',
  },
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 10 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  keyGenerator: (req) => {
    const email = String(req.body?.email || '').toLowerCase().trim();
    return `${ipKey(req)}:email:${email}`;
  },
  message: {
    error: 'too_many_requests',
    error_description: 'محاولات دخول كثيرة لهذا الحساب. حاول لاحقًا.',
  },
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 120 : 3000,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  keyGenerator: ipKey,
  message: {
    error: 'too_many_requests',
    error_description: 'محاولات تجديد كثيرة. حاول لاحقًا.',
  },
});

// ─── Signup: 5/ساعة لكل IP (يبقى على IP لأنه قبل المصادقة) ───
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { trustProxy: false },
  keyGenerator: (req) => `ip:${ipKeyGenerator ? ipKeyGenerator(req.ip) : req.ip}`,
  message: {
    error: 'too_many_requests',
    error_description: 'محاولات تسجيل كثيرة. حاول لاحقًا.',
  },
});

module.exports = {
  authLimiter,
  loginLimiter,
  loginIpLimiter,
  refreshLimiter,
  apiLimiter,
  signupLimiter,
};
