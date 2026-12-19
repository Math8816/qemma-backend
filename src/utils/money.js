// ═══════════════════════════════════════════════
//  src/utils/money.js  —  v2
//  حساب مالي موحّد — العملة ر.ع (3 خانات عشرية)
//
//  ✅ المصدر الوحيد للأرقام المالية
//  ✅ يدعم النسب (discount_percent / tax_percent) والمبالغ
//  ✅ يخصم خصم البند ويُرجع line_total لكل بند
//  ✅ توافق رجعي: computeTotals(items, { discount, tax, paid })
// ═══════════════════════════════════════════════

const { getRequestCurrency } = require('./currencyContext');

// الافتراضي = 3 خانات (OMR) · إعدادات المنصة قد تغيّرها إلى 2 (EGP/USD) عند التحميل
let DECIMALS = Number(process.env.MONEY_DECIMALS || 3);
let FACTOR = 10 ** DECIMALS;

function activeDecimals() {
  const ctx = getRequestCurrency();
  return Number.isInteger(ctx?.decimals) ? ctx.decimals : DECIMALS;
}

// 💱 ضبط عدد الخانات العشرية حسب عملة المنصة (OMR=3 · EGP/USD=2)
function setCurrencyDecimals(decimals) {
  const next = Number(decimals);
  if (!Number.isInteger(next) || next < 0 || next > 4) return DECIMALS;
  DECIMALS = next;
  FACTOR = 10 ** DECIMALS;
  return DECIMALS;
}

// ───────────────────────────────────────────────
//  🔢 تقريب HALF-UP آمن
// ───────────────────────────────────────────────
function shift(value, decimals) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  return Number(`${mantissa}e${Number(exponent) + decimals}`);
}

function round(value, decimals = activeDecimals()) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  if (abs >= 1e15) return sign * abs;
  return sign * shift(Math.round(shift(abs, decimals)), -decimals);
}

function money(value) {
  return round(value, activeDecimals());
}

function badRequest(code, message, details) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = code;
  if (details) err.details = details;
  return err;
}

function assertPercent(value, code, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw badRequest(code, `${label} يجب أن تكون بين 0 و100`);
  }
  return n;
}

/**
 * computeTotals — الإصدار الثاني
 *
 * items: [{ quantity, price, discount? }]   // discount = خصم الوحدة (مبلغ)
 * options: discountPercent | taxPercent  ← النسب (المسار الموصى به)
 *          discount | tax              ← مبالغ (توافق رجعي)
 *          paid · allowEmpty
 */
function computeTotals(items = [], options = {}) {
  const { discountPercent, taxPercent, paid = 0, allowEmpty = false } = options;

  const discountAmountInput =
    options.discountAmount !== undefined ? options.discountAmount : options.discount;
  const taxAmountInput =
    options.taxAmount !== undefined ? options.taxAmount : options.tax;

  if (!Array.isArray(items) || items.length === 0) {
    if (!allowEmpty) throw badRequest('items_required', 'الفاتورة تحتاج بندًا واحدًا على الأقل');
  }

  // 1) البنود: تحقق + line_total
  const normalizedItems = [];
  let subtotal = 0;

  for (const item of items) {
    const quantity = Number(item.quantity);
    const price = Number(item.price);
    const itemDiscount = Number(item.discount ?? 0);

    if (!Number.isFinite(quantity) || !Number.isFinite(price)) {
      throw badRequest('invalid_item', 'كمية أو سعر غير صالح في أحد البنود');
    }
    if (!Number.isFinite(itemDiscount)) {
      throw badRequest('invalid_item_discount', 'خصم البند غير صالح');
    }
    if (quantity < 0 || price < 0) {
      throw badRequest('invalid_item', 'الكمية والسعر يجب أن يكونا غير سالبين');
    }
    if (itemDiscount < 0 || itemDiscount > price) {
      throw badRequest(
        'invalid_item_discount',
        'خصم البند يجب أن يكون بين صفر وسعر الوحدة'
      );
    }

    // سياسة التقريب: نُقرّب إجمالي البند (لا سعر الوحدة)
    const unitNet = price - itemDiscount;
    const lineTotal = round(unitNet * quantity);
    subtotal = round(subtotal + lineTotal);

    normalizedItems.push({
      ...item,
      price: round(price),
      discount: round(itemDiscount),
      unit_net: round(unitNet),
      line_total: lineTotal,
    });
  }

  // 2) الخصم والضريبة
  let discountAmount;
  let discountPercentUsed = null;

  if (discountPercent !== undefined && discountPercent !== null) {
    if (discountAmountInput !== undefined && discountAmountInput !== null) {
      throw badRequest('ambiguous_discount', 'أرسل إما discount_percent أو discount_amount — لا الاثنين');
    }
    discountPercentUsed = assertPercent(discountPercent, 'invalid_discount_percent', 'نسبة الخصم');
    discountAmount = round((subtotal * discountPercentUsed) / 100);
  } else {
    discountAmount = round(discountAmountInput ?? 0);
    if (discountAmount < 0) {
      throw badRequest('invalid_amounts', 'الخصم يجب أن يكون غير سالب');
    }
  }

  if (discountAmount > subtotal) {
    throw badRequest('discount_exceeds_subtotal', 'الخصم أكبر من مجموع البنود');
  }

  const taxableAmount = round(subtotal - discountAmount);

  let taxAmount;
  let taxPercentUsed = null;

  if (taxPercent !== undefined && taxPercent !== null) {
    if (taxAmountInput !== undefined && taxAmountInput !== null) {
      throw badRequest('ambiguous_tax', 'أرسل إما tax_percent أو tax_amount — لا الاثنين');
    }
    taxPercentUsed = assertPercent(taxPercent, 'invalid_tax_percent', 'نسبة الضريبة');
    taxAmount = round((taxableAmount * taxPercentUsed) / 100);
  } else {
    taxAmount = round(taxAmountInput ?? 0);
    if (taxAmount < 0) {
      throw badRequest('invalid_amounts', 'الضريبة يجب أن تكون غير سالبة');
    }
  }

  // 3) الإجمالي والمدفوع
  const total = round(taxableAmount + taxAmount);

  const p = round(paid);
  if (p < 0) {
    throw badRequest('invalid_amounts', 'المدفوع يجب أن يكون غير سالب');
  }
  if (p > total) {
    throw badRequest('paid_exceeds_total', 'المبلغ المدفوع أكبر من إجمالي الفاتورة');
  }

  return {
    items: normalizedItems,
    subtotal,
    discount_percent: discountPercentUsed,
    discount_amount: discountAmount,
    taxable_amount: taxableAmount,
    tax_percent: taxPercentUsed,
    tax_amount: taxAmount,
    total,
    paid: p,
    remaining: round(total - p),
    // توافق رجعي
    discount: discountAmount,
    tax: taxAmount,
  };
}

module.exports = {
  get DECIMALS() {
    return activeDecimals();
  },
  get FACTOR() {
    return 10 ** activeDecimals();
  },
  setCurrencyDecimals,
  round,
  money,
  computeTotals,
  badRequest,
  assertPercent,
};
