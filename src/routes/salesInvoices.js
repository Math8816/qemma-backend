// ═══════════════════════════════════════════════════════════════
//  src/routes/salesInvoices.js  —  v2 (الجولة 3)
//  فواتير المبيعات + الأصناف + Ledger + Stock
//
// الإجماليات من البنود فقط (نسب discount_percent/tax_percent)
// previous_balance من قاعدة البيانات (لا من العميل)
// line_total من محرّك الحساب لا qty×price
// تحقق مخزون اختياري (ALLOW_NEGATIVE_STOCK)
// profit / cost_total محسوبان على الخادم
// PUT paid ⇒ قيد دفعة + إعادة رصيد
// PUT cancelled ⇒ عكس مخزون + قيد عكسي
// DELETE ⇒ عكس كامل ثم حذف (متوافق مع الواجهة الحالية)
// استجابة غنية: items + balance_after + profit
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const servicePool = require('../db-service');
const { queryAsUser } = require('../db-rls');
const { optionalAuth, JWT_SECRET } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { recordMovement } = require('../services/inventorySync');
const {
  applyInventoryCostMovement,
  costRound,
} = require('../services/inventoryCosting');
const { lockInventoryTenant } = require('../services/inventoryLock');
const { assertPeriodOpen } = require('../services/accountingPeriodLock');
const { reverseLedgerEntriesForAccount } = require('../services/ledgerReversal');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { requirePermission } = require('../middleware/permissions');
const { notifyAdmins } = require('../services/notificationService');
const { computeTotals, money, badRequest, round } = require('../utils/money');
const { postTreasuryEntry, reverseTreasuryForSource, syncTreasuryToAmount } = require('../services/treasuryPosting');
const { sendDbError } = require('../utils/dbErrorResponse');
const { deriveInvoicePercentages } = require('../utils/invoicePercent');
const { resolvePharmacyAccess } = require('../services/pharmacy/access');
const { getSettings } = require('../services/settings/settingsService');

const router = express.Router();
router.use(auditMiddleware);

const INVOICE_SHARE_TTL = process.env.INVOICE_SHARE_TTL || '90d';

// أثناء الترحيل: الواجهة الحالية ترسل النسب داخل discount/tax
//    (وليس discount_percent/tax_percent). بعد تحديث الواجهة اضبطها false.
const LEGACY_FIELDS_ARE_PERCENT =
  String(process.env.LEGACY_DISCOUNT_IS_PERCENT ?? 'true') === 'true';

function computeFromBody(items, body, paid) {
  const hasDiscountPercent = body.discount_percent !== undefined && body.discount_percent !== null;
  const hasTaxPercent = body.tax_percent !== undefined && body.tax_percent !== null;

  const discountPercent = hasDiscountPercent
    ? body.discount_percent
    : LEGACY_FIELDS_ARE_PERCENT
    ? body.discount
    : undefined;

  const taxPercent = hasTaxPercent
    ? body.tax_percent
    : LEGACY_FIELDS_ARE_PERCENT
    ? body.tax
    : undefined;

  return computeTotals(items, {
    discountPercent,
    taxPercent,
    ...(discountPercent === undefined ? { discount: body.discount } : {}),
    ...(taxPercent === undefined ? { tax: body.tax } : {}),
    paid,
  });
}

// ───────────────────────────────────────────────
// تاريخ محلي
// ───────────────────────────────────────────────
function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pickDate(value) {
  if (!value) return todayLocal();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
    const e = new Error('تاريخ غير صالح');
    e.statusCode = 400;
    e.code = 'invalid_date';
    throw e;
  }
  return value;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireUuid(value, field) {
  if (!value) return null;
  if (!UUID_RE.test(String(value))) {
    const e = new Error(`معرّف غير صالح:${field}`);
    e.statusCode = 400;
    e.code = 'invalid_identifier';
    e.field = field;
    throw e;
  }
  return value;
}

function buildInvoiceShareToken(invoice) {
  if (!invoice?.id || !invoice?.tenant_id || invoice.status === 'cancelled') {
    return null;
  }

  try {
    return jwt.sign(
      {
        purpose: 'sales_invoice_share',
        invoice_id: invoice.id,
        tenant_id: invoice.tenant_id,
        organization_id: invoice.organization_id || null,
      },
      JWT_SECRET,
      {
        expiresIn: INVOICE_SHARE_TTL,
        issuer: 'stokzi',
        audience: 'invoice-share',
      }
    );
  } catch (err) {
    console.error('Invoice share token error:', err.message);
    return null;
  }
}

function toPublicInvoice(row) {
  return {
    invoice_number: row.invoice_number,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    customer_previous_balance: row.previous_balance,
    previous_balance: row.previous_balance,
    employee_name: row.employee_name,
    sales_rep_name: row.sales_rep_name,
    price_type: row.price_type,
    subtotal: row.subtotal,
    discount: row.discount,
    tax: row.tax,
    discount_percent: row.discount_percent,
    tax_percent: row.tax_percent,
    total: row.total,
    paid: row.paid,
    remaining: row.remaining,
    status: row.status,
    date: row.date,
    notes: row.notes,
    sales_invoice_items: (row.sales_invoice_items || []).map((item) => ({
      product_name: item.product_name,
      unit_name: item.unit_name,
      quantity: item.quantity,
      price: item.price,
      discount: item.discount,
      total: item.total,
    })),
  };
}

// ───────────────────────────────────────────────
// بيانات الوحدات (سعر/تكلفة/مخزون/اسم)
// ───────────────────────────────────────────────
async function loadUnitMeta(client, tenantId, items) {
  const map = new Map();

  for (const item of items) {
    if (!item.product_id || !item.unit_id) continue;
    requireUuid(item.product_id, 'product_id');
    requireUuid(item.unit_id, 'unit_id');
    const key = `${item.product_id}::${item.unit_id}`;
    if (map.has(key)) continue;

    const res = await client.query(
      `SELECT pu.unit_id, pu.retail_price, pu.wholesale_price, pu.cost,
 pu.quantity,
 COALESCE(pu.conversion_factor, 1) AS conversion_factor,
 COALESCE(p.weighted_avg_cost, 0) AS weighted_avg_cost,
 u.name AS unit_name,
 (
 SELECT bp.quantity
 FROM product_units bp
 WHERE bp.tenant_id = pu.tenant_id
 AND bp.product_id = pu.product_id
 AND bp.is_base = TRUE
 LIMIT 1
 ) AS base_stock
 FROM product_units pu
 LEFT JOIN units u ON u.id = pu.unit_id
 LEFT JOIN products p ON p.id = pu.product_id AND p.tenant_id = pu.tenant_id
 WHERE pu.product_id = $1 AND pu.unit_id = $2 AND pu.tenant_id = $3`,
      [item.product_id, item.unit_id, tenantId]
    );

    const row = res.rows[0];
    const factor = row && Number(row.conversion_factor) > 0
      ? Number(row.conversion_factor)
      : 1;
    const hasBaseStock = row?.base_stock !== null && row?.base_stock !== undefined;
    const baseStock = row
      ? hasBaseStock
        ? Math.max(0, Number(row.base_stock) || 0)
        : Math.max(0, (Number(row.quantity) || 0) * factor)
      : 0;
    map.set(key, {
      exists: Boolean(row),
      unit_name: row?.unit_name || null,
      retail_price: row ? Number(row.retail_price) || 0 : 0,
      wholesale_price: row ? Number(row.wholesale_price) || 0 : 0,
      cost: row ? Number(row.cost) || 0 : 0,
      weighted_avg_cost: row ? Number(row.weighted_avg_cost) || 0 : 0,
      base_stock: baseStock,
      factor,
    });
  }

  return map;
}

// ───────────────────────────────────────────────
// تجهيز البنود: سعر/تكلفة + تحقق مخزون
// ───────────────────────────────────────────────
function prepareItems(rawItems, unitMeta, { priceType = 'retail' } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw badRequest('items_required', 'الفاتورة تحتاج بندًا واحدًا على الأقل');
  }

  const violations = [];
  // إجمالي الكمية المطلوبة بوحدة الأساس لكل منتج (حتى لو تعددت الوحدات في نفس الفاتورة)
  const productDemands = new Map();

  const items = rawItems.map((item) => {
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw badRequest('invalid_item', 'كمية البند يجب أن تكون أكبر من صفر');
    }

    if (!item.product_id) {
      throw badRequest('invalid_item', 'معرّف المنتج مطلوب في كل بند');
    }
    if (!item.unit_id) {
      throw badRequest('invalid_item', 'وحدة البند مطلوبة');
    }
    requireUuid(item.product_id, 'product_id');
    requireUuid(item.unit_id, 'unit_id');

    const key = `${item.product_id}::${item.unit_id}`;
    const meta = unitMeta.get(key) || {};

    if (!meta.exists) {
      throw badRequest('invalid_item', 'الوحدة غير مهيّأة لهذا المنتج');
    }

    const dbPrice =
      priceType === 'wholesale' && meta.wholesale_price > 0
        ? meta.wholesale_price
        : meta.retail_price || 0;

    const price =
      item.price !== undefined && item.price !== null && item.price !== ''
        ? Number(item.price)
        : dbPrice;

    if (!Number.isFinite(price) || price < 0) {
      throw badRequest('invalid_item', 'سعر البند غير صالح');
    }

    // تحقق المخزون الإلزامي (سياسة: لا رصيد سالب)
    // الرصيد الفعلي محسوب بوحدة الأساس، والطلب يُحوَّل إلى وحدة الأساس بمعامل الوحدة.
    {
      const factor = Number(meta.factor) > 0 ? Number(meta.factor) : 1;
      const baseStock = Math.max(0, Number(meta.base_stock) || 0);
      const requiredBase = quantity * factor;

      const demand = productDemands.get(item.product_id) || {
        product_id: item.product_id,
        base_stock: baseStock,
        required_base: 0,
        first_unit_id: item.unit_id,
        first_factor: factor,
        first_quantity: quantity,
      };
      demand.base_stock = Math.max(demand.base_stock, baseStock);
      demand.required_base += requiredBase;
      productDemands.set(item.product_id, demand);
    }

    const factor = Number(meta.factor) > 0 ? Number(meta.factor) : 1;
    const weightedAvgCost = Number(meta.weighted_avg_cost) || 0;
    const legacyBaseCost =
      Number(meta.cost) > 0 ? Number(meta.cost) / Math.max(factor, 0.0001) : 0;
    const baseUnitCost = weightedAvgCost > 0 ? weightedAvgCost : legacyBaseCost;

    return {
      product_id: item.product_id || null,
      product_name: item.product_name || null,
      unit_id: item.unit_id || null,
      unit_name: item.unit_name || meta.unit_name || null,
      quantity,
      price,
      discount: Number(item.discount ?? 0) || 0,
      cost: costRound(baseUnitCost * factor),
      base_unit_cost: costRound(baseUnitCost),
      cost_total: money(baseUnitCost * quantity * factor),
      factor,
      conversion_factor: factor,
      base_quantity: round(quantity * factor),
    };
  });

  for (const demand of productDemands.values()) {
    const requiredBase = Number(demand.required_base.toFixed(6));
    if (requiredBase > demand.base_stock + 1e-6) {
      violations.push({
        product_id: demand.product_id,
        unit_id: demand.first_unit_id,
        available: Math.max(0, Math.floor(demand.base_stock / demand.first_factor)),
        requested: demand.first_quantity,
        available_base: demand.base_stock,
        requested_base: requiredBase,
      });
    }
  }

  if (violations.length > 0) {
    const err = new Error('الكمية غير كافية لبعض البنود');
    err.statusCode = 409;
    err.code = 'insufficient_stock';
    err.details = violations;
    throw err;
  }

  return items;
}

// ───────────────────────────────────────────────
// إعادة بناء رصيد العميل من الـ ledger
// ───────────────────────────────────────────────
async function refreshCustomerBalance(client, tenantId, customerId) {
  await client.query(
    `SELECT id FROM customers
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE`,
    [customerId, tenantId]
  );
  await client.query(
    `UPDATE customers c
 SET balance = COALESCE(
 (SELECT COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0)
 FROM ledger_entries
 WHERE tenant_id = $1 AND account_id = $2 AND account_type = 'customer'),
 0
 ), updated_at = NOW()
 WHERE id = $2 AND tenant_id = $1`,
    [tenantId, customerId]
  );

  const res = await client.query(
    `SELECT balance FROM customers WHERE id = $1 AND tenant_id = $2`,
    [customerId, tenantId]
  );
  return Number(res.rows[0]?.balance || 0);
}

// ───────────────────────────────────────────────
// خصم الشحنات بنظام FEFO (الأقرب انتهاءً أولًا)
// ───────────────────────────────────────────────
async function consumeFefoBatches(client, {
  tenantId,
  organizationId,
  productId,
  productName,
  invoiceId,
  sourceItemId,
  baseQuantity,
  saleDate,
  createdBy,
}) {
  let remaining = Number(baseQuantity) || 0;
  if (remaining <= 0) return [];

  const batches = await client.query(
    `SELECT id, batch_number, expiry_date, quantity_base
 FROM product_batches
 WHERE tenant_id = $1
 AND product_id = $2
 AND quantity_base > 0
 AND expiry_date >= $3
 ORDER BY expiry_date ASC, created_at ASC, id ASC
 FOR UPDATE`,
    [tenantId, productId, saleDate]
  );

  const allocations = [];

  for (const batch of batches.rows) {
    if (remaining <= 1e-9) break;
    const available = Number(batch.quantity_base) || 0;
    if (available <= 0) continue;

    const take = Math.min(available, remaining);
    if (take <= 1e-9) continue;

    await client.query(
      `UPDATE product_batches
 SET quantity_base = quantity_base - $1, updated_at = NOW()
 WHERE id = $2`,
      [take, batch.id]
    );

    await client.query(
      `INSERT INTO inventory_batch_allocations
 (tenant_id, organization_id, product_id, batch_id,
 source_type, source_id, source_item_id, direction, quantity_base, created_by)
 VALUES ($1, $2, $3, $4, 'sale', $5, $6, 'consume', $7, $8)`,
      [
        tenantId,
        organizationId,
        productId,
        batch.id,
        invoiceId,
        sourceItemId,
        take,
        createdBy,
      ]
    );

    allocations.push({
      batch_id: batch.id,
      batch_number: batch.batch_number,
      expiry_date: batch.expiry_date,
      quantity_base: take,
    });

    remaining = round(remaining - take);
  }

  if (remaining > 1e-6) {
    const err = new Error(
      `لا توجد شحنات صالحة كافية للدواء "${productName || 'الدواء'}" — المتبقي${remaining}بالوحدة الأساسية`
    );
    err.statusCode = 409;
    err.code = 'insufficient_batch_stock';
    err.details = [
      {
        product_id: productId,
        product_name: productName,
        remaining_base: remaining,
      },
    ];
    throw err;
  }

  return allocations;
}

// ───────────────────────────────────────────────
// عكس أثر الفاتورة (مخزون + ledger)
// ───────────────────────────────────────────────
async function reverseInvoiceEffects(client, user, invoice, items, reason) {
  const tenantId = user.tenant_id;

  const allocationResult = await client.query(
    `SELECT batch_id, SUM(quantity_base)::numeric AS quantity_base
 FROM inventory_batch_allocations
 WHERE tenant_id = $1
 AND source_type = 'sale'
 AND source_id = $2
 AND direction = 'consume'
 GROUP BY batch_id`,
    [tenantId, invoice.id]
  );
  const batchAllocations = allocationResult.rows;

  for (const item of items) {
    if (!item.product_id || !item.unit_id) continue;

    const factor =
      Number(item.conversion_factor) > 0 ? Number(item.conversion_factor) : 1;
    const baseUnitCost =
      Number(item.base_unit_cost) > 0
        ? Number(item.base_unit_cost)
        : Number(item.cost || 0) / factor;

    await applyInventoryCostMovement({
      client,
      tenantId,
      productId: item.product_id,
      baseQuantityDelta: Math.abs(Number(item.quantity || 0)) * factor,
      baseUnitCost,
    });

    await recordMovement(client, {
      tenantId,
      organizationId: user.organization_id || null,
      productId: item.product_id,
      productName: item.product_name,
      unitId: item.unit_id,
      changeAmount: Math.abs(Number(item.quantity || 0)),
      entryType: 'adjustment',
      reason,
      referenceId: invoice.id,
      referenceNumber: `${invoice.invoice_number}-REVERSE`,
      unitCost: Number(item.cost || 0),
      baseUnitCost,
      createdBy: user.sub,
      createdByName: user.email,
      date: todayLocal(),
      allowNegative: false,
    });
  }

  for (const allocation of batchAllocations) {
    await client.query(
      `UPDATE product_batches
 SET quantity_base = quantity_base + $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
      [allocation.quantity_base, allocation.batch_id, tenantId]
    );
  }

  if (batchAllocations.length > 0) {
    await client.query(
      `DELETE FROM inventory_batch_allocations
 WHERE tenant_id = $1
 AND source_type = 'sale'
 AND source_id = $2
 AND direction = 'consume'`,
      [tenantId, invoice.id]
    );
  }

  if (invoice.customer_id) {
    await reverseLedgerEntriesForAccount(client, {
      tenantId,
      accountId: invoice.customer_id,
      accountType: 'customer',
      referenceId: invoice.id,
      reason: reason || 'إلغاء الفاتورة',
    });
    await refreshCustomerBalance(client, tenantId, invoice.customer_id);
  }
}

// ───────────────────────────────────────────────
// إشعارات
// ───────────────────────────────────────────────
async function safeNotify(payload) {
  try {
    await notifyAdmins(payload);
  } catch (notifErr) {
    console.warn('Notification failed (non-fatal):', notifErr.message);
  }
}

// ═══════════════════════════════════════════════
//  GET /api/sales-invoices/public/:token
//  عرض فاتورة عبر رابط موقّع (بدون تسجيل دخول)
// ═══════════════════════════════════════════════
router.get('/public/:token', async (req, res) => {
  try {
    let payload;
    try {
      payload = jwt.verify(req.params.token, JWT_SECRET, {
        issuer: 'stokzi',
        audience: 'invoice-share',
      });
    } catch {
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }

    if (
      payload?.purpose !== 'sales_invoice_share' ||
      !payload.invoice_id ||
      !payload.tenant_id
    ) {
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }

    const result = await servicePool.query(
      `SELECT si.*, sr.full_name AS sales_rep_name,
 COALESCE(si.customer_phone, c.phone) AS customer_phone_resolved,
 COALESCE(si.customer_name, c.full_name) AS customer_name_resolved,
 COALESCE((SELECT json_agg(sii ORDER BY sii.created_at)
 FROM sales_invoice_items sii WHERE sii.invoice_id = si.id), '[]'::json) AS sales_invoice_items
 FROM sales_invoices si
 LEFT JOIN sales_reps sr
 ON sr.id = si.sales_rep_id
 AND sr.tenant_id = si.tenant_id
 LEFT JOIN customers c
 ON c.id = si.customer_id
 AND c.tenant_id = si.tenant_id
 WHERE si.id = $1
 AND si.tenant_id = $2
 LIMIT 1`,
      [payload.invoice_id, payload.tenant_id]
    );

    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }
    if (row.status === 'cancelled') {
      return res.status(410).json({ ok: false, error: 'invoice_unavailable' });
    }

    const { settings } = await getSettings('tenant', {
      tenantId: payload.tenant_id,
      privileged: true,
    });

    const lang = String(req.query.lang || 'ar')
      .toLowerCase()
      .startsWith('en')
      ? 'en'
      : 'ar';

    const printSettings = {
      header: settings.invoice_header || '',
      footer: settings.invoice_footer || '',
      currency: settings.currency || null,
      currencySymbol: settings.currency_symbol || null,
      store: {
        name: settings.name || '',
        phone: settings.phone || '',
        address: settings.address || '',
        logo: settings.logo || '',
      },
    };

    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.json({
      ok: true,
      data: {
        invoice: toPublicInvoice(row),
        print_settings: printSettings,
        lang,
        expires_at: payload.exp
          ? new Date(payload.exp * 1000).toISOString()
          : null,
      },
    });
  } catch (err) {
    console.error('GET /sales-invoices/public error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/sales-invoices/rls/list
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const { customer_id, status, start_date, end_date, include, limit = 200 } = req.query;

    let where = 'WHERE 1=1';
    const params = [];

    if (customer_id) {
      params.push(customer_id);
      where += ` AND si.customer_id = $${params.length}`;
    }
    if (status) {
      params.push(status);
      where += ` AND si.status = $${params.length}`;
    }
    if (start_date) {
      params.push(start_date);
      where += ` AND si.date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      where += ` AND si.date <= $${params.length}`;
    }

    params.push(Math.min(parseInt(limit) || 200, 500));

    // البنود تُعاد دائمًا (توافق مع شاشة المرتجعات التي تقرأ items من القائمة)
    const itemsSelect = `, COALESCE((SELECT json_agg(sii ORDER BY sii.created_at)
 FROM sales_invoice_items sii WHERE sii.invoice_id = si.id), '[]'::json) AS sales_invoice_items`;

    const result = await queryAsUser(
      user,
      `SELECT si.*, sr.full_name AS sales_rep_name,
 COALESCE(si.customer_phone, c.phone) AS customer_phone_resolved,
 COALESCE(si.customer_name, c.full_name) AS customer_name_resolved${itemsSelect}
 FROM sales_invoices si
 LEFT JOIN sales_reps sr
 ON sr.id = si.sales_rep_id
 AND sr.tenant_id = si.tenant_id
 LEFT JOIN customers c
 ON c.id = si.customer_id
 AND c.tenant_id = si.tenant_id
${where}
 ORDER BY si.created_at DESC
 LIMIT $${params.length}`,
      params
    );

    const data = result.rows.map((invoice) => ({
      ...invoice,
      share_token: buildInvoiceShareToken(invoice),
    }));

    res.json({ ok: true, count: data.length, data });
  } catch (err) {
    console.error('GET /sales-invoices/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/sales-invoices/rls/:id
// ═══════════════════════════════════════════════
router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT si.*, sr.full_name AS sales_rep_name,
 COALESCE(si.customer_phone, c.phone) AS customer_phone_resolved,
 COALESCE(si.customer_name, c.full_name) AS customer_name_resolved,
 COALESCE((SELECT json_agg(sii ORDER BY sii.created_at)
 FROM sales_invoice_items sii WHERE sii.invoice_id = si.id), '[]'::json) AS sales_invoice_items
 FROM sales_invoices si
 LEFT JOIN sales_reps sr
 ON sr.id = si.sales_rep_id
 AND sr.tenant_id = si.tenant_id
 LEFT JOIN customers c
 ON c.id = si.customer_id
 AND c.tenant_id = si.tenant_id
 WHERE si.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }

    res.json({
      ok: true,
      data: {
        ...result.rows[0],
        share_token: buildInvoiceShareToken(result.rows[0]),
      },
    });
  } catch (err) {
    console.error('GET /sales-invoices/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/sales-invoices/rls — إنشاء (ذرّي)
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, requirePermission('sales'), idempotencyMiddleware, async (req, res) => {
  const client = await pool.connect();
  let step = 'init';
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const pharmacyAccess = await resolvePharmacyAccess(user);
    const isPharmacy = pharmacyAccess.allowed === true;

    const {
      invoice_number,
      customer_id, customer_name, customer_phone, sales_rep_id,
      employee_id: requestedEmployeeId,
      price_type = 'retail',
      paid = 0,
      cash_received = null,
      date, notes,
      items: rawItems = [],
    } = req.body;

    const saleDate = pickDate(date);

    requireUuid(customer_id, 'customer_id');
    requireUuid(sales_rep_id, 'sales_rep_id');
    requireUuid(requestedEmployeeId, 'employee_id');

    if (!invoice_number) {
      return res.status(400).json({ ok: false, error: 'invoice_number_required' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);
    await assertPeriodOpen(client, tenantId, saleDate);

    // 0) الموظف الأصلي (يُقبل فقط إن كان عضوًا نشطًا في نفس المحل)
    let employeeId = user.sub;
    let employeeName = user.email || null;
    if (user.sub) {
      const empRes = await client.query(
        `SELECT full_name FROM users WHERE id = $1 AND tenant_id = $2`,
        [user.sub, tenantId]
      );
      employeeName = empRes.rows[0]?.full_name || employeeName;
    }
    if (requestedEmployeeId && requestedEmployeeId !== user.sub) {
      const requested = await client.query(
        `SELECT id, full_name FROM users
          WHERE id = $1 AND tenant_id = $2 AND is_active = true`,
        [requestedEmployeeId, tenantId]
      );
      if (requested.rows[0]) {
        employeeId = requested.rows[0].id;
        employeeName =
          requested.rows[0].full_name || employeeName;
      }
    }

    // 1) بيانات الوحدات + البنود
    const unitMeta = await loadUnitMeta(client, tenantId, rawItems);
    const items = prepareItems(rawItems, unitMeta, { priceType: price_type });

    // 2) الإجماليات (نسب أو مبالغ — لا إجمالي من العميل)
    let totals;
    try {
      totals = computeFromBody(items, req.body, 0);

      // نقود مستلمة (POS): paid = min(cash, total) · change = cash − total
      const cash = cash_received !== null && cash_received !== undefined
        ? money(cash_received)
        : null;
      if (cash !== null && cash < 0) {
        throw badRequest('invalid_amounts', 'المبلغ المستلم غير صالح');
      }

      let effectivePaid = money(paid);
      if (cash !== null) effectivePaid = Math.min(cash, totals.total);
      if (effectivePaid > totals.total) {
        throw badRequest('paid_exceeds_total', 'المبلغ المدفوع أكبر من إجمالي الفاتورة');
      }

      totals.paid = effectivePaid;
      totals.remaining = money(totals.total - effectivePaid);
      totals.change = cash !== null ? money(Math.max(0, cash - totals.total)) : 0;
    } catch (calcErr) {
      await client.query('ROLLBACK');
      return res.status(calcErr.statusCode || 400).json({
        ok: false,
        error: calcErr.code || 'invalid_invoice',
        message: calcErr.message,
        ...(calcErr.details && { details: calcErr.details }),
      });
    }

    // 3) previous_balance من DB (قفل الصف)
    let previousBalance = 0;
    if (customer_id) {
      const balRes = await client.query(
        `SELECT balance FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [customer_id, tenantId]
      );
      previousBalance = Number(balRes.rows[0]?.balance || 0);
    }

    // 4) profit / cost_total
    const costTotal = money(
      totals.items.reduce(
        (sum, item) =>
          sum +
          (Number(item.cost_total) ||
            (Number(item.cost) || 0) * (Number(item.quantity) || 0)),
        0
      )
    );
    const profit = money(totals.total - totals.tax_amount - costTotal);
    const invoicePercentages = deriveInvoicePercentages(totals);

    // 5) الرأس
    step = 'invoice_header';
    const invResult = await client.query(
      `INSERT INTO sales_invoices
 (invoice_number, customer_id, customer_name, customer_phone,
 sales_rep_id, employee_id, employee_name, price_type, previous_balance,
 subtotal, discount, tax, total, paid, remaining,
 discount_percent, tax_percent,
 date, notes, tenant_id, organization_id, cost_total, profit)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
 RETURNING *`,
      [
        invoice_number,
        customer_id || null,
        customer_name || null,
        customer_phone || null,
        sales_rep_id || null,
        employeeId,
        employeeName,
        price_type || 'retail',
        money(previousBalance),
        totals.subtotal,
        totals.discount_amount,
        totals.tax_amount,
        totals.total,
        totals.paid,
        totals.remaining,
        invoicePercentages.discount_percent,
        invoicePercentages.tax_percent,
        pickDate(date),
        notes || null,
        tenantId,
        user.organization_id || null,
        costTotal,
        profit,
      ]
    );
    const invoice = invResult.rows[0];

    // 6) البنود
    step = 'items';
    if (isPharmacy) {
      for (const item of totals.items) {
        const itemResult = await client.query(
          `INSERT INTO sales_invoice_items
 (invoice_id, product_id, product_name, quantity, price, discount, total,
 unit_id, unit_name, tenant_id, organization_id, conversion_factor, base_quantity,
 cost, base_unit_cost, cost_total)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
 RETURNING id`,
          [
            invoice.id,
            item.product_id,
            item.product_name,
            item.quantity,
            money(item.price),
            money(item.discount || 0),
            money(item.line_total),
            item.unit_id,
            item.unit_name,
            tenantId,
            user.organization_id || null,
            item.conversion_factor,
            item.base_quantity,
            item.cost,
            item.base_unit_cost,
            item.cost_total,
          ]
        );
        item.item_id = itemResult.rows[0].id;
      }
    } else {
      const values = [];
      const placeholders = totals.items.map((item, i) => {
        const base = i * 16;
        values.push(
          invoice.id,
          item.product_id,
          item.product_name,
          item.quantity,
          money(item.price),
          money(item.discount || 0),
          money(item.line_total),
          item.unit_id,
          item.unit_name,
          tenantId,
          user.organization_id || null,
          item.conversion_factor,
          item.base_quantity,
          item.cost,
          item.base_unit_cost,
          item.cost_total
        );
        return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},$${base + 13},$${base + 14},$${base + 15},$${base + 16})`;
      });

      await client.query(
        `INSERT INTO sales_invoice_items
 (invoice_id, product_id, product_name, quantity, price, discount, total,
 unit_id, unit_name, tenant_id, organization_id, conversion_factor, base_quantity,
 cost, base_unit_cost, cost_total)
 VALUES${placeholders.join(',')}`,
        values
      );
    }

    // 7) المخزون + خصم شحنات FEFO للصيدلية
    step = 'stock_movement';
    for (const item of totals.items) {
      if (!item.product_id || !item.unit_id) continue;

      let batchId = null;

      if (isPharmacy) {
        const baseQuantity = round(
          Number(item.quantity || 0) * (Number(item.factor) || 1)
        );
        const batchAllocations = await consumeFefoBatches(client, {
          tenantId,
          organizationId: user.organization_id || null,
          productId: item.product_id,
          productName: item.product_name,
          invoiceId: invoice.id,
          sourceItemId: item.item_id,
          baseQuantity,
          saleDate,
          createdBy: user.sub,
        });

        item.base_quantity = baseQuantity;
        item.batch_allocations = batchAllocations;
        if (batchAllocations.length === 1) {
          batchId = batchAllocations[0].batch_id;
        }
      }

      await recordMovement(client, {
        tenantId,
        organizationId: user.organization_id || null,
        productId: item.product_id,
        productName: item.product_name,
        unitId: item.unit_id,
        changeAmount: -Number(item.quantity || 0),
        entryType: 'sale',
        reason: 'فاتورة مبيعات',
        referenceId: invoice.id,
        referenceNumber: invoice_number,
        unitCost: item.cost,
        baseUnitCost: item.base_unit_cost,
        createdBy: user.sub,
        createdByName: user.email,
        date: saleDate,
        allowNegative: false,
        batchId,
        notificationLink: isPharmacy ? '/pharmacy/sales' : '/store/sales',
      });
    }

    // 8) Ledger
    step = 'ledger';
    if (customer_id && totals.total > 0) {
      await client.query(
        `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type,
 entry_type, reference_id, reference_number,
 debit, credit, description, entry_date, metadata,
 tax_amount, tax_rate, subtotal)
 VALUES ($1,$2,$3,'customer','invoice',$4,$5,$6,0,$7,$8,$9,$10,$11,$12)`,
        [
          tenantId, user.organization_id || null,
          customer_id, invoice.id, invoice_number,
          totals.total, `فاتورة مبيعات${invoice_number}`,
          pickDate(date), JSON.stringify({ invoice_number }),
          totals.tax_amount,
          invoicePercentages.tax_percent,
          money(totals.total - totals.tax_amount),
        ]
      );
    }

    if (customer_id && totals.paid > 0) {
      await client.query(
        `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type,
 entry_type, reference_id, reference_number,
 debit, credit, description, entry_date, metadata)
 VALUES ($1,$2,$3,'customer','payment',$4,$5,0,$6,$7,$8,$9)`,
        [
          tenantId, user.organization_id || null,
          customer_id, invoice.id, invoice_number,
          totals.paid, `دفعة فاتورة${invoice_number}`,
          pickDate(date),
          JSON.stringify({ payment_type: 'invoice_payment', invoice_number }),
        ]
      );
    }

    step = 'balance';
    let customerBalanceAfter = null;
    if (customer_id && (totals.total > 0 || totals.paid > 0)) {
      customerBalanceAfter = await refreshCustomerBalance(client, tenantId, customer_id);
    }

    // الخزينة: قبض الجزء المدفوع فقط
    step = 'treasury';
    if (Number(totals.paid) > 0) {
      await postTreasuryEntry(client, {
        tenantId,
        userId: user.sub,
        type: 'receipt',
        amount: totals.paid,
        method: ['cash', 'card', 'transfer', 'cheque'].includes(req.body.payment_method)
          ? req.body.payment_method
          : 'cash',
        partyType: 'customer',
        partyId: customer_id || null,
        reference: invoice_number,
        description: `تحصيل فاتورة بيع${invoice_number}`,
        txnDate: pickDate(date),
        sourceType: 'sales_invoice',
        sourceId: invoice.id,
        sourceKey: 'payment',
      });
    }

    step = 'commit';
    await client.query('COMMIT');

    await req.audit({
      action: 'create',
      tableName: 'sales_invoices',
      recordId: invoice.id,
      newData: invoice,
    });

    await safeNotify({
      tenantId,
      organizationId: user.organization_id || null,
      title: 'فاتورة مبيعات جديدة',
      message: `${invoice_number}—${Number(totals.total).toFixed(2)}ج.م${customer_name ? `—${customer_name}` : ''}`,
      type: 'success',
      link: isPharmacy ? '/pharmacy/sales' : '/store/sales',
    });

    res.status(201).json({
      ok: true,
      data: {
        ...invoice,
        sales_invoice_items: totals.items.map((item) => ({
          product_id: item.product_id,
          product_name: item.product_name,
          unit_id: item.unit_id,
          unit_name: item.unit_name,
          quantity: item.quantity,
          price: money(item.price),
          discount: money(item.discount || 0),
          total: money(item.line_total),
          conversion_factor: item.conversion_factor ?? null,
          base_quantity: item.base_quantity ?? null,
          batch_allocations: item.batch_allocations || [],
        })),
        customer_balance_after: customerBalanceAfter,
        cost_total: costTotal,
        profit,
        change: totals.change,
        totals: {
          subtotal: totals.subtotal,
          discount_amount: totals.discount_amount,
          taxable_amount: totals.taxable_amount,
          tax_amount: totals.tax_amount,
          total: totals.total,
          paid: totals.paid,
          remaining: totals.remaining,
        },
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /sales-invoices/rls error:', {
      step,
      code: err.code,
      constraint: err.constraint,
      table: err.table,
      column: err.column,
      detail: err.detail,
      message: err.message,
    });

    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'invoice_number_exists' });
    }
    if (sendDbError(res, err)) return;
    if (err.statusCode && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code,
        message: err.message,
        ...(err.field && { field: err.field }),
        ...(err.details && { details: err.details }),
      });
    }
    const exposeErrorDetails =
      String(process.env.ALLOW_ERROR_DETAILS || '').toLowerCase() === 'true';
    res.status(500).json({
      ok: false,
      error: 'internal_server_error',
      ...(exposeErrorDetails && {
        step,
        code: err.code,
        constraint: err.constraint,
        message: err.message,
      }),
    });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/sales-invoices/rls/:id
//  paid ⇒ قيد دفعة/تسوية · status=cancelled ⇒ عكس
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, requirePermission('sales'), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    const pharmacyAccess = await resolvePharmacyAccess(user);
    const isPharmacy = pharmacyAccess.allowed === true;

    const allowed = ['status', 'paid', 'notes'];
    const updates = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) updates[k] = req.body[k];
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ ok: false, error: 'no_valid_fields' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);

    const curRes = await client.query(
      `SELECT * FROM sales_invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }
    const current = curRes.rows[0];
    let balanceAfter = null;

    if (updates.paid !== undefined) {
      await assertPeriodOpen(client, tenantId, todayLocal());
    }
    if (updates.status === 'cancelled') {
      await assertPeriodOpen(client, tenantId, current.date);
    }

    // ─── paid ───
    if (updates.paid !== undefined) {
      const newPaid = money(updates.paid);
      if (!Number.isFinite(Number(updates.paid)) || newPaid < 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: 'invalid_paid_amount' });
      }
      const total = money(current.total);
      if (newPaid > total) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          ok: false,
          error: 'paid_exceeds_total',
          message: 'المبلغ المدفوع أكبر من إجمالي الفاتورة',
        });
      }

      const delta = money(newPaid - money(current.paid));
      updates.paid = newPaid;
      updates.remaining = money(total - newPaid);

      if (current.customer_id && delta !== 0) {
        // delta>0: دفعة إضافية (credit) · delta<0: تخفيض الدفعة (debit)
        const credit = delta > 0 ? Math.abs(delta) : 0;
        const debit = delta < 0 ? Math.abs(delta) : 0;
        await client.query(
          `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type,
 entry_type, reference_id, reference_number,
 debit, credit, description, entry_date, metadata)
 VALUES ($1,$2,$3,'customer','payment',$4,$5,$6,$7,$8,$9,$10)`,
          [
            tenantId,
            user.organization_id || null,
            current.customer_id,
            current.id,
            current.invoice_number,
            debit,
            credit,
            delta > 0
              ? `دفعة إضافية${current.invoice_number}`
              : `تسوية دفعة${current.invoice_number}`,
            todayLocal(),
            JSON.stringify({ payment_type: 'invoice_payment_adjustment', delta }),
          ]
        );
        balanceAfter = await refreshCustomerBalance(client, tenantId, current.customer_id);
      }

      // تسوية الخزينة مع المبلغ المدفوع الجديد
      await syncTreasuryToAmount(client, {
        tenantId,
        userId: user.sub,
        sourceType: 'sales_invoice',
        sourceId: current.id,
        baseType: 'receipt',
        targetAmount: newPaid,
        partyType: 'customer',
        partyId: current.customer_id || null,
        reference: current.invoice_number,
        description: `تسوية دفعة الفاتورة${current.invoice_number}`,
      });
    }

    // ─── status ───
    if (updates.status !== undefined) {
      const next = updates.status;
      if (next === 'cancelled' && current.status !== 'cancelled') {
        const itemsRes = await client.query(
          `SELECT * FROM sales_invoice_items WHERE invoice_id = $1`,
          [current.id]
        );
        await reverseInvoiceEffects(
          client, user, current, itemsRes.rows,
          `إلغاء الفاتورة${current.invoice_number}`
        );
        await reverseTreasuryForSource(client, {
          tenantId,
          userId: user.sub,
          sourceType: 'sales_invoice',
          sourceId: current.id,
          reason: `عكس خزينة إلغاء الفاتورة${current.invoice_number}`,
        });
        balanceAfter = current.customer_id
          ? await refreshCustomerBalance(client, tenantId, current.customer_id)
          : balanceAfter;
      } else if (next !== 'cancelled' && current.status === 'cancelled') {
        await client.query('ROLLBACK');
        return res.status(409).json({
          ok: false,
          error: 'invalid_status_transition',
          message: 'لا يمكن إعادة تفعيل فاتورة ملغاة — أنشئ فاتورة جديدة',
        });
      }
    }

    const setClause = Object.keys(updates)
      .map((k, i) => `${k}= $${i + 1}`)
      .join(', ');
    const values = Object.values(updates);
    values.push(req.params.id);

    const result = await client.query(
      `UPDATE sales_invoices
 SET ${setClause}, updated_at = NOW()
 WHERE id = $${values.length}
 RETURNING *`,
      values
    );

    await client.query('COMMIT');

    await req.audit({
      action: 'update',
      tableName: 'sales_invoices',
      recordId: req.params.id,
      oldData: current,
      newData: result.rows[0],
    });

    await safeNotify({
      tenantId,
      organizationId: user.organization_id || null,
      title: 'تحديث فاتورة مبيعات',
      message: `${result.rows[0].invoice_number}—${result.rows[0].status || 'updated'}`,
      type: 'info',
      link: isPharmacy ? '/pharmacy/sales' : '/store/sales',
    });

    res.json({
      ok: true,
      data: { ...result.rows[0], customer_balance_after: balanceAfter },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /sales-invoices/rls/:id error:', err.message);

    if (sendDbError(res, err)) return;
    if (err.statusCode && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code,
        message: err.message,
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  POST /api/sales-invoices/rls/:id/payments
//  دفعة على فاتورة قائمة — قيد + رصيد (ذرّي)
// ═══════════════════════════════════════════════
router.post('/rls/:id/payments', optionalAuth, requirePermission('sales'), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;

    const amount = money(req.body.amount);
    if (!Number.isFinite(Number(req.body.amount)) || amount <= 0) {
      return res.status(400).json({ ok: false, error: 'invalid_amount' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await assertPeriodOpen(client, tenantId, pickDate(req.body.date));

    const curRes = await client.query(
      `SELECT * FROM sales_invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }
    const current = curRes.rows[0];

    if (current.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(409).json({ ok: false, error: 'invoice_cancelled' });
    }

    const remainingNow = money(money(current.total) - money(current.paid));
    if (amount > remainingNow) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        ok: false,
        error: 'amount_exceeds_remaining',
        message: 'الدفعة أكبر من المتبقي على الفاتورة',
        details: { remaining: remainingNow },
      });
    }

    if (current.customer_id) {
      await client.query(
        `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type,
 entry_type, reference_id, reference_number,
 debit, credit, description, entry_date, metadata)
 VALUES ($1,$2,$3,'customer','payment',$4,$5,0,$6,$7,$8,$9)`,
        [
          tenantId,
          user.organization_id || null,
          current.customer_id,
          current.id,
          current.invoice_number,
          amount,
          `دفعة على الفاتورة${current.invoice_number}`,
          pickDate(req.body.date),
          JSON.stringify({
            payment_type: 'invoice_payment',
            method: req.body.method || 'cash',
          }),
        ]
      );
    }

    const newPaid = money(money(current.paid) + amount);
    const newRemaining = money(money(current.total) - newPaid);

    const upd = await client.query(
      `UPDATE sales_invoices
 SET paid = $1, remaining = $2, updated_at = NOW()
 WHERE id = $3 AND tenant_id = $4
 RETURNING *`,
      [newPaid, newRemaining, current.id, tenantId]
    );

    const balanceAfter = current.customer_id
      ? await refreshCustomerBalance(client, tenantId, current.customer_id)
      : null;

    // الخزينة: قبض الدفعة المسجّلة على الفاتورة
    await postTreasuryEntry(client, {
      tenantId,
      userId: user.sub,
      type: 'receipt',
      amount,
      method: ['cash', 'card', 'transfer', 'cheque'].includes(req.body.method)
        ? req.body.method
        : 'cash',
      partyType: 'customer',
      partyId: current.customer_id || null,
      reference: current.invoice_number,
      description: `دفعة على الفاتورة${current.invoice_number}`,
      txnDate: pickDate(req.body.date),
      sourceType: 'sales_invoice',
      sourceId: current.id,
      sourceKey: `payment-${Date.now()}`,
    });

    await client.query('COMMIT');

    await req.audit({
      action: 'payment',
      tableName: 'sales_invoices',
      recordId: current.id,
      newData: { amount, paid: newPaid, remaining: newRemaining },
    });

    res.json({
      ok: true,
      data: {
        ...upd.rows[0],
        amount,
        customer_balance_after: balanceAfter,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /sales-invoices/rls/:id/payments error:', err.message);
    if (sendDbError(res, err)) return;
    if (err.statusCode && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code || 'business_error',
        message: err.message,
        ...(err.details && { details: err.details }),
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/sales-invoices/rls/:id
//  عكس كامل (مخزون + ledger) ثم حذف — ذرّي
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, requirePermission('sales_void'), async (req, res) => {
  return res.status(409).json({
    ok: false,
    error: 'use_cancel',
    message: 'لا يمكن حذف فاتورة مبيعات — استخدم الإلغاء للحفاظ على القيود المحاسبية',
  });
});

module.exports = router;
// Expose the pure preparation helper for unit tests (does not affect routing).
module.exports._test = { prepareItems, loadUnitMeta };
