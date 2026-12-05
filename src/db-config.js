// src/db-config.js
const { types } = require('pg');

// ═══════════════════════════════════════════════════════════
//  🔢 Type Parsers — تحويل NUMERIC/BIGINT إلى Number
//  ⚠️ ملاحظة: NUMERIC يُحوَّل إلى float لأغراض التوافق مع الواجهة.
//  الحسابات المالية الحساسة تتم في src/utils/money.js (3 خانات عشرية).
//  لتحويل NUMERIC إلى نص دقيق (Decimal): PG_NUMERIC_AS_STRING=true
// ═══════════════════════════════════════════════════════════
const numericAsString = process.env.PG_NUMERIC_AS_STRING === 'true';

types.setTypeParser(20,   (v) => v === null ? null : parseInt(v, 10));    // BIGINT / INT8
types.setTypeParser(21,   (v) => v === null ? null : parseInt(v, 10));    // SMALLINT / INT2
types.setTypeParser(23,   (v) => v === null ? null : parseInt(v, 10));    // INTEGER / INT4
types.setTypeParser(700,  (v) => v === null ? null : parseFloat(v));      // FLOAT4 / REAL
types.setTypeParser(701,  (v) => v === null ? null : parseFloat(v));      // FLOAT8 / DOUBLE
types.setTypeParser(1700, (v) => {
  if (v === null) return null;
  return numericAsString ? v : parseFloat(v);                             // NUMERIC / DECIMAL
});

// DATE يُعاد كنص 'YYYY-MM-DD' لتفادي إزاحة اليوم حسب المنطقة الزمنية
types.setTypeParser(1082, (v) => v);

// ═══════════════════════════════════════════════════════════
//  📅 Date/Time — الإبقاء كما هي (string ISO)
// ═══════════════════════════════════════════════════════════
// (لا تعديل — الافتراضي جيد)

console.log('✅ pg type parsers configured');