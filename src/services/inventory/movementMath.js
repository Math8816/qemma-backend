// ═══════════════════════════════════════════════
//  src/services/inventory/movementMath.js
//  منطق حركة المخزون النقي (بلا قاعدة بيانات)
// ═══════════════════════════════════════════════

const { round } = require('../../utils/money');

function invalidMovement(message) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = 'invalid_movement';
  return err;
}

/**
 * يحسب الرصيد الجديد ويتحقق من عدم السالب للبيع
 * @returns {{ previousQty: number, newQty: number, changeAmount: number }}
 */
function computeMovement({ previousQty, changeAmount, entryType, allowNegative = false }) {
  const prev = Number(previousQty);
  const change = Number(changeAmount);

  if (!Number.isFinite(prev) || !Number.isFinite(change)) {
    throw invalidMovement('كمية غير صالحة في حركة المخزون');
  }

  const newQty = round(prev + change);

  if (newQty < 0 && change < 0 && !allowNegative) {
    const err = new Error(
      `الكمية غير كافية — المتوفر: ${prev}, المطلوب: ${Math.abs(change)}`
    );
    err.statusCode = 409;
    err.code = 'insufficient_stock';
    err.details = [
      {
        available: prev,
        requested: Math.abs(change),
      },
    ];
    throw err;
  }

  return { previousQty: prev, newQty, changeAmount: change };
}

/**
 * يحدد نوع تنبيه المخزون (أو null)
 * - out: نفد المخزون
 * - low: انخفض إلى الحد الأدنى أو أقل
 */
function getStockAlert({ previousQty, newQty, minQuantity, changeAmount }) {
  const min = Number(minQuantity) || 0;
  const change = Number(changeAmount) || 0;

  // التنبيهات للحركات التي تُنقص المخزون فقط
  if (change >= 0 || min <= 0) return null;

  if (newQty <= 0) return 'out';

  if (newQty <= min && previousQty > min) return 'low';

  return null;
}

module.exports = {
  computeMovement,
  getStockAlert,
};
