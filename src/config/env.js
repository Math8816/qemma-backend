// ═══════════════════════════════════════════════
//  src/config/env.js
//  التحقق من متغيرات البيئة عند الإقلاع
//  ⚠️ يجب استيراده أول سطر في server.js
// ═══════════════════════════════════════════════

require('dotenv').config();

const REQUIRED = [
  'JWT_SECRET',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
];

const missing = REQUIRED.filter((key) => !process.env[key]);

if (missing.length > 0) {
  const message = `متغيرات بيئة مطلوبة غير موجودة: ${missing.join(', ')}`;

  if (process.env.NODE_ENV === 'production') {
    // في الإنتاج: لا نسمح أبدًا بالعمل بسر احتياطي
    throw new Error(message);
  }

  console.warn(`⚠️ ${message} — سيتم استخدام قيم التطوير الافتراضية`);
}

if (process.env.NODE_ENV === 'production' && process.env.JWT_SECRET.length < 32) {
  // تحذير فقط: لا نُسقط الخدمة بسبب طول السر، لكن يُنصح بتدويره
  console.warn('⚠️ JWT_SECRET أقصر من 32 حرفًا — يُنصح بتدويره');
}

module.exports = {
  required: REQUIRED,
  missing,
};
