// ═══════════════════════════════════════════════
//  src/utils/dbErrorResponse.js
//  خريطة موحّدة لأخطاء قاعدة البيانات إلى ردود 4xx
// ═══════════════════════════════════════════════

const FK_MAP = {
  sales_invoices_employee_id_fkey: 'employee_invalid',
  inventory_log_created_by_fkey: 'actor_invalid',
  treasury_accounts_created_by_fkey: 'actor_invalid',
  treasury_transactions_created_by_fkey: 'actor_invalid',
  cash_shifts_user_id_fkey: 'actor_invalid',
  cash_counts_counted_by_fkey: 'actor_invalid',
  treasury_transfers_created_by_fkey: 'actor_invalid',
  operating_expense_entries_created_by_fkey: 'actor_invalid',
  operating_expense_entries_employee_id_fkey: 'employee_invalid',
};

/**
 * يرسل ردًا 4xx لأخطاء القيود المعروفة.
 * @returns {boolean} true إذا تم الرد
 */
function sendDbError(res, err) {
  if (!err || !err.code) return false;

  if (err.code === '23503') {
    return Boolean(
      res.status(422).json({
        ok: false,
        error: FK_MAP[err.constraint] || 'related_record_invalid',
        constraint: err.constraint,
      })
    );
  }

  if (err.code === '23514') {
    const isStock = String(err.constraint || '').includes('stock');
    return Boolean(
      res.status(isStock ? 409 : 422).json({
        ok: false,
        error: isStock ? 'insufficient_stock' : 'constraint_violation',
        constraint: err.constraint,
      })
    );
  }

  if (err.code === '23502') {
    return Boolean(
      res.status(400).json({
        ok: false,
        error: 'missing_field',
        field: err.column,
      })
    );
  }

  if (err.code === '22P02') {
    return Boolean(
      res.status(400).json({
        ok: false,
        error: 'invalid_identifier',
        ...(err.field && { field: err.field }),
      })
    );
  }

  if (err.code === '22007' || err.code === '22008') {
    return Boolean(
      res.status(400).json({
        ok: false,
        error: 'invalid_date',
      })
    );
  }

  if (err.code === '22003') {
    return Boolean(
      res.status(400).json({
        ok: false,
        error: 'value_out_of_range',
      })
    );
  }

  return false;
}

module.exports = { sendDbError };
