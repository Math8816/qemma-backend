// ═══════════════════════════════════════════════
//  src/middleware/validateUuid.js
//  تحقق مركزي من معاملات المسار وحقول UUID في الجسم
//  يمنع أخطاء 500 الناتجة عن "undefined" / قيم غير UUID
// ═══════════════════════════════════════════════

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

// أسماء معاملات المسار التي يجب أن تكون UUID
const UUID_PARAMS = [
  'id',
  'tenantId',
  'tenant_id',
  'userId',
  'user_id',
  'customerId',
  'customer_id',
  'supplierId',
  'supplier_id',
  'productId',
  'product_id',
  'unitId',
  'unit_id',
  'branchId',
  'branch_id',
  'accountId',
  'account_id',
  'organizationId',
  'organization_id',
  'invoiceId',
  'invoice_id',
  'returnId',
  'return_id',
  'periodId',
  'period_id',
  'categoryId',
  'category_id',
  'companyId',
  'company_id',
  'salesRepId',
  'sales_rep_id',
];

// حقول الجسم التي يجب أن تكون UUID (تُترك null/'' كما هي)
const UUID_BODY_FIELDS = new Set([
  'id',
  'tenant_id',
  'organization_id',
  'user_id',
  'customer_id',
  'supplier_id',
  'product_id',
  'unit_id',
  'branch_id',
  'account_id',
  'invoice_id',
  'return_id',
  'period_id',
  'category_id',
  'company_id',
  'sales_rep_id',
  'reference_id',
  'parent_id',
]);

function rejectParam(res, req, name) {
  const isTenant = /tenant/i.test(name) || /\/tenants/.test(req.baseUrl || '');
  return res.status(400).json({
    ok: false,
    error: isTenant ? 'invalid_tenant_id' : 'invalid_id',
    field: name,
    message: 'معرّف غير صالح',
  });
}

// يُسجَّل عبر app.param
// توقيع Express: (req, res, next, value, name)
function uuidParam(req, res, next, value, name) {
  if (process.env.DEBUG_UUID_PARAM === 'true') {
    console.log('[uuidParam]', name, JSON.stringify(value));
  }
  if (value === undefined) return next();
  if (!isUuid(String(value))) return rejectParam(res, req, name || 'id');
  next();
}

function checkObject(obj, req, res) {
  for (const key of Object.keys(obj)) {
    if (!UUID_BODY_FIELDS.has(key)) continue;
    const value = obj[key];
    if (value === undefined || value === null || value === '') continue;
    if (!isUuid(String(value))) {
      return rejectParam(res, req, key);
    }
  }
  return null;
}

// Middleware عام بعد body parser
function validateUuidBody(req, res, next) {
  const body = req.body;
  if (!body || typeof body !== 'object') return next();

  if (Array.isArray(body)) {
    for (const row of body) {
      if (row && typeof row === 'object' && !Array.isArray(row)) {
        const rejected = checkObject(row, req, res);
        if (rejected) return rejected;
      }
    }
    return next();
  }

  const rejected = checkObject(body, req, res);
  if (rejected) return rejected;
  next();
}

module.exports = {
  isUuid,
  UUID_PARAMS,
  uuidParam,
  validateUuidBody,
};
