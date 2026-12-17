// src/utils/invoicePercent.js
// Derive invoice tax/discount percentages while preserving stored values.

function roundPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

function hasProvidedPercent(value) {
  return value !== undefined && value !== null && value !== '';
}

/**
 * Returns the percentages used by an invoice.
 * Prefers stored percent columns, and falls back to deriving them from
 * the stored amounts when old rows only have amounts (or a zero default).
 */
function deriveInvoicePercentages(invoice = {}) {
  const subtotal = Number(invoice.subtotal) || 0;
  const discount = Number(
    invoice.discount !== undefined ? invoice.discount : invoice.discount_amount
  ) || 0;
  const tax = Number(
    invoice.tax !== undefined ? invoice.tax : invoice.tax_amount
  ) || 0;
  const taxable = Number(
    invoice.taxable_amount !== undefined
      ? invoice.taxable_amount
      : subtotal - discount
  ) || 0;

  const storedDiscount = Number(invoice.discount_percent);
  const storedTax = Number(invoice.tax_percent);
  const useStoredDiscount =
    hasProvidedPercent(invoice.discount_percent) &&
    Number.isFinite(storedDiscount) &&
    (storedDiscount !== 0 || discount === 0);
  const useStoredTax =
    hasProvidedPercent(invoice.tax_percent) &&
    Number.isFinite(storedTax) &&
    (storedTax !== 0 || tax === 0);

  return {
    discount_percent: useStoredDiscount
      ? roundPercent(storedDiscount)
      : subtotal > 0
        ? roundPercent((discount / subtotal) * 100)
        : 0,
    tax_percent: useStoredTax
      ? roundPercent(storedTax)
      : taxable > 0
        ? roundPercent((tax / taxable) * 100)
        : 0,
  };
}

module.exports = { deriveInvoicePercentages, roundPercent };
