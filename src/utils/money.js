// ═══════════════════════════════════════════════
//  src/utils/money.js
//  حساب مالي موحّد — العملة ر.ع (3 خانات عشرية)
//  ✅ كل الإجماليات تُحسب على الخادم من البنود
// ═══════════════════════════════════════════════

const DECIMALS = Number(process.env.MONEY_DECIMALS || 3);
const FACTOR = 10 ** DECIMALS;

function round(value, decimals = DECIMALS) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;

  // تقريب عشري نصف-للأعلى بدون أخطاء التمثيل الثنائي
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  const shifted = Number(`${abs}e${decimals}`);
  const rounded = Math.round(shifted);
  return sign * Number(`${rounded}e-${decimals}`);
}

function money(value) {
  return round(value, DECIMALS);
}

function badRequest(code, message, details) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = code;
  if (details) err.details = details;
  return err;
}

/**
 * يحسب إجماليات الفاتورة من البنود فقط — لا يثق بأي إجمالي قادم من العميل
 */
function computeTotals(items = [], { discount = 0, tax = 0, paid = 0 } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw badRequest('items_required', 'الفاتورة تحتاج بندًا واحدًا على الأقل');
  }

  let subtotal = 0;

  for (const item of items) {
    const quantity = Number(item.quantity);
    const price = Number(item.price);

    if (!Number.isFinite(quantity) || !Number.isFinite(price)) {
      throw badRequest('invalid_item', 'كمية أو سعر غير صالح في أحد البنود');
    }
    if (quantity < 0 || price < 0) {
      throw badRequest('invalid_item', 'الكمية والسعر يجب أن يكونا غير سالبين');
    }

    subtotal += quantity * price;
  }

  subtotal = round(subtotal);

  const d = round(discount);
  const t = round(tax);
  const p = round(paid);

  if (d < 0 || t < 0 || p < 0) {
    throw badRequest('invalid_amounts', 'الخصم والضريبة والمدفوع يجب أن تكون غير سالبة');
  }
  if (d > subtotal) {
    throw badRequest('discount_exceeds_subtotal', 'الخصم أكبر من مجموع البنود');
  }

  const total = round(subtotal - d + t);

  if (p > total) {
    throw badRequest('paid_exceeds_total', 'المبلغ المدفوع أكبر من إجمالي الفاتورة');
  }

  return {
    subtotal,
    discount: d,
    tax: t,
    total,
    paid: p,
    remaining: round(total - p),
  };
}

module.exports = {
  DECIMALS,
  FACTOR,
  round,
  money,
  computeTotals,
};
