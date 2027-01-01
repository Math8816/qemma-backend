// ═══════════════════════════════════════════════════════════════
//  src/routes/returns.js  —  v2 (الجولة 2)
//  المرتجعات + الأصناف — RLS + حساب على الخادم + ذرّية كاملة
//
// كل الإجماليات تُحسب من البنود (لا total من العميل)
// الرأس + البنود في معاملة واحدة
// لا اعتماد عند الإنشاء (يُنشأ pending دائمًا)
// PUT للمسودات فقط، وتغيير الحالة عبر /status فقط
// FOR UPDATE + idempotent على تغيير الحالة
// منع الإرجاع الزائد (Σ returned ≤ sold)
// inventory_log = المصدر الوحيد
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const {
  requireReturnPermission,
  requireAnyPermission,
} = require('../middleware/permissions');
const { recordMovement } = require('../services/inventorySync');
const {
  applyInventoryCostMovement,
  costRound,
} = require('../services/inventoryCosting');
const { lockInventoryTenant } = require('../services/inventoryLock');
const { assertPeriodOpen } = require('../services/accountingPeriodLock');
const { factorOf } = require('../helpers/unitConversion');
const { resolvePharmacyAccess } = require('../services/pharmacy/access');
const { notifyAdmins } = require('../services/notificationService');
const { computeTotals, money, badRequest, round } = require('../utils/money');
const { sendDbError } = require('../utils/dbErrorResponse');
const { postTreasuryEntry } = require('../services/treasuryPosting');
const { deriveInvoicePercentages } = require('../utils/invoicePercent');

const router = express.Router();
router.use(auditMiddleware);

const RETURN_TYPES = ['sales_return', 'purchase_return'];
const STATUSES = ['pending', 'approved', 'rejected'];

// ───────────────────────────────────────────────
// تاريخ محلي (بدل UTC ⇒ لا انزياح يوم)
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

function isValidBatchExpiry(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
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

// أثناء الترحيل: الواجهة ترسل النسب داخل discount/tax
const LEGACY_FIELDS_ARE_PERCENT =
  String(process.env.LEGACY_DISCOUNT_IS_PERCENT ?? 'true') === 'true';

// ───────────────────────────────────────────────
// حساب إجماليات المرتجع من البنود
// ───────────────────────────────────────────────
function computeReturnTotals(items, body) {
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
  });
}

// ───────────────────────────────────────────────
// تكلفة بنود المرتجع: من الفاتورة الأصلية أو المتوسط الحالي
// ───────────────────────────────────────────────
async function resolveReturnItemCosts(
  client,
  tenantId,
  { type, invoiceId, purchaseInvoiceId, items }
) {
  const isSales = type === 'sales_return';
  const sourceId = isSales ? invoiceId : purchaseInvoiceId;
  const sourceCosts = new Map();

  if (sourceId) {
    const table = isSales ? 'sales_invoice_items' : 'purchase_invoice_items';
    const costExpression = 'SUM(cost * quantity)';
    const result = await client.query(
      `SELECT product_id, unit_id,
              CASE
                WHEN SUM(quantity) > 0
                  THEN ${costExpression} / SUM(quantity)
                ELSE 0
              END AS cost_per_unit
         FROM ${table}
        WHERE invoice_id = $1 AND tenant_id = $2
        GROUP BY product_id, unit_id`,
      [sourceId, tenantId]
    );
    for (const row of result.rows) {
      sourceCosts.set(
        `${row.product_id}::${row.unit_id}`,
        Number(row.cost_per_unit) || 0
      );
    }
  }

  for (const item of items) {
    const key = `${item.product_id}::${item.unit_id}`;
    const productRes = await client.query(
      `SELECT GREATEST(COALESCE(pu.conversion_factor, 1), 0.0001) AS factor,
              COALESCE(p.weighted_avg_cost, 0) AS weighted_avg_cost
         FROM product_units pu
         JOIN products p
           ON p.id = pu.product_id
          AND p.tenant_id = pu.tenant_id
        WHERE pu.tenant_id = $1
          AND pu.product_id = $2
          AND pu.unit_id = $3`,
      [tenantId, item.product_id, item.unit_id]
    );
    const factor = Number(productRes.rows[0]?.factor) || 1;
    const averageCost = Number(productRes.rows[0]?.weighted_avg_cost) || 0;
    const fallbackCost = isSales
      ? averageCost * factor
      : Number(item.price) > 0
      ? Number(item.price)
      : averageCost * factor;
    const unitCost = sourceCosts.has(key)
      ? sourceCosts.get(key)
      : fallbackCost;

    item.cost = costRound(unitCost);
    item.base_unit_cost = costRound(unitCost / Math.max(factor, 0.0001));
    item.cost_total = money(unitCost * (Number(item.quantity) || 0));
    item.factor = factor;
    item.conversion_factor = factor;
    item.base_quantity = round((Number(item.quantity) || 0) * factor);
  }
}

async function loadSourceInvoicePercents(user, type, invoiceId, purchaseInvoiceId) {
  const isSales = type === 'sales_return';
  const sourceId = isSales ? invoiceId : purchaseInvoiceId;
  if (!sourceId) return null;
  const table = isSales ? 'sales_invoices' : 'purchase_invoices';

  try {
    const result = await queryAsUser(
      user,
      `SELECT subtotal, discount, tax, discount_percent, tax_percent
 FROM ${table}
 WHERE id = $1`,
      [sourceId]
    );
    const invoice = result.rows?.[0];
    return invoice ? deriveInvoicePercentages(invoice) : null;
  } catch (err) {
    console.warn('source invoice percents fallback failed:', err.message);
    return null;
  }
}

// ───────────────────────────────────────────────
// التحقق من الكميات المرجعية (منع الإرجاع الزائد)
//  sold: من بنود الفاتورة الأصلية
//  returned: من المرتجعات غير المرفوضة لنفس الفاتورة
// ───────────────────────────────────────────────
async function assertNoOverReturn(client, user, { type, invoiceId, purchaseInvoiceId, currentReturnId, items }) {
  const isSales = type === 'sales_return';
  const sourceId = isSales ? invoiceId : purchaseInvoiceId;
  if (!sourceId) return; // مرتجع حر بلا فاتورة ⇒ لا قيد مرجعي

  const itemsTable = isSales ? 'sales_invoice_items' : 'purchase_invoice_items';
  const itemInvoiceFk = isSales ? 'invoice_id' : 'invoice_id';
  const returnsJoin = isSales
    ? `JOIN returns r ON r.id = ri.return_id
 WHERE r.invoice_id = $1 AND r.type = 'sales_return'`
    : `JOIN returns r ON r.id = ri.return_id
 WHERE r.purchase_invoice_id = $1 AND r.type = 'purchase_return'`;

  // 1) الكميات المُباعة
  const soldRes = await client.query(
    `SELECT product_id, unit_id, COALESCE(SUM(quantity), 0)::numeric AS qty
 FROM ${itemsTable}
 WHERE ${itemInvoiceFk}= $1
 GROUP BY product_id, unit_id`,
    [sourceId]
  );
  const sold = new Map();
  for (const row of soldRes.rows) {
    sold.set(`${row.product_id}::${row.unit_id}`, Number(row.qty) || 0);
  }

  // 2) المُرتجع سابقًا (غير المرفوض)، مع استثناء المرتجع الحالي عند التعديل
  const params = [sourceId];
  let exclude = '';
  if (currentReturnId) {
    params.push(currentReturnId);
    exclude = `AND r.id <> $${params.length}`;
  }
  const returnedRes = await client.query(
    `SELECT ri.product_id, ri.unit_id, COALESCE(SUM(ri.quantity), 0)::numeric AS qty
 FROM return_items ri
${returnsJoin}
 AND r.tenant_id = $${params.length + 1}
 AND r.status <> 'rejected'${exclude}
 GROUP BY ri.product_id, ri.unit_id`,
    [...params, user.tenant_id]
  );
  const returned = new Map();
  for (const row of returnedRes.rows) {
    returned.set(`${row.product_id}::${row.unit_id}`, Number(row.qty) || 0);
  }

  // 3) المقارنة
  const violations = [];
  for (const item of items) {
    const key = `${item.product_id}::${item.unit_id}`;
    const soldQty = sold.get(key) || 0;
    const already = returned.get(key) || 0;
    const requested = Number(item.quantity) || 0;
    if (already + requested > soldQty) {
      violations.push({
        product_id: item.product_id,
        unit_id: item.unit_id,
        sold: soldQty,
        already_returned: already,
        requested,
        available_to_return: Math.max(0, soldQty - already),
      });
    }
  }

  if (violations.length > 0) {
    throw badRequest('over_return', 'الكمية المطلوبة تتجاوز الكمية المُباعة', violations);
  }
}

// ───────────────────────────────────────────────
// تطبيع البنود والتحقق منها
// ───────────────────────────────────────────────
function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw badRequest('items_required', 'المرتجع يحتاج بندًا واحدًا على الأقل');
  }
  return rawItems.map((item) => {
    const quantity = Number(item.quantity);
    const price = Number(item.price);
    const discount = Number(item.discount ?? 0);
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
    if (!Number.isFinite(price) || price < 0) {
      throw badRequest('invalid_item', 'سعر البند غير صالح');
    }
    return {
      product_id: item.product_id || null,
      product_name: item.product_name || null,
      unit_id: item.unit_id || null,
      quantity,
      price,
      discount,
      reason: item.reason || null,
      batch_number:
        item.batch_number === undefined || item.batch_number === null
          ? null
          : String(item.batch_number).trim(),
      expiry_date: item.expiry_date || null,
    };
  });
}

// ───────────────────────────────────────────────
// إرجاع كميات المرتجع إلى الشحنات الأصلية (FEFO sale)
// ───────────────────────────────────────────────
async function restoreSaleBatchesForReturn(client, {
  tenantId,
  organizationId,
  invoiceId,
  returnId,
  returnItemId,
  productId,
  productName,
  baseQuantity,
  createdBy,
}) {
  let remaining = Number(baseQuantity) || 0;
  if (!invoiceId || remaining <= 0) return [];

  const consumed = await client.query(
    `SELECT a.batch_id,
 pb.expiry_date,
 pb.created_at,
 SUM(a.quantity_base)::numeric AS consumed_base
 FROM inventory_batch_allocations a
 JOIN product_batches pb ON pb.id = a.batch_id
 WHERE a.tenant_id = $1
 AND a.source_type = 'sale'
 AND a.source_id = $2
 AND a.direction = 'consume'
 AND a.product_id = $3
 GROUP BY a.batch_id, pb.expiry_date, pb.created_at
 ORDER BY pb.expiry_date DESC, pb.created_at DESC`,
    [tenantId, invoiceId, productId]
  );

  if (consumed.rows.length === 0) return [];

  const restored = await client.query(
    `SELECT a.batch_id, SUM(a.quantity_base)::numeric AS restored_base
 FROM inventory_batch_allocations a
 JOIN returns r ON r.id = a.source_id
 WHERE a.tenant_id = $1
 AND a.source_type = 'sale_return'
 AND a.direction = 'restore'
 AND r.type = 'sales_return'
 AND r.invoice_id = $2
 AND a.product_id = $3
 AND (r.status = 'approved' OR r.id = $4)
 GROUP BY a.batch_id`,
    [tenantId, invoiceId, productId, returnId]
  );

  const restoredMap = new Map(
    restored.rows.map((row) => [row.batch_id, Number(row.restored_base) || 0])
  );

  const allocations = [];

  for (const batch of consumed.rows) {
    if (remaining <= 1e-9) break;
    const consumedBase = Number(batch.consumed_base) || 0;
    const alreadyRestored = restoredMap.get(batch.batch_id) || 0;
    const available = consumedBase - alreadyRestored;
    if (available <= 1e-9) continue;

    const take = Math.min(available, remaining);

    await client.query(
      `UPDATE product_batches
 SET quantity_base = quantity_base + $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
      [take, batch.batch_id, tenantId]
    );

    await client.query(
      `INSERT INTO inventory_batch_allocations
 (tenant_id, organization_id, product_id, batch_id,
 source_type, source_id, source_item_id, direction, quantity_base, created_by)
 VALUES ($1, $2, $3, $4, 'sale_return', $5, $6, 'restore', $7, $8)`,
      [
        tenantId,
        organizationId,
        productId,
        batch.batch_id,
        returnId,
        returnItemId,
        take,
        createdBy,
      ]
    );

    allocations.push({ batch_id: batch.batch_id, quantity_base: take });
    remaining = round(remaining - take);
  }

  if (remaining > 1e-6) {
    const err = new Error(
      `لا توجد كميات مبيعة كافية لإرجاعها إلى شحنات الدواء "${productName || 'الدواء'}"`
    );
    err.statusCode = 409;
    err.code = 'return_batch_stock_unavailable';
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

async function consumePurchaseBatchesForReturn(client, {
  tenantId,
  organizationId,
  purchaseInvoiceId,
  returnId,
  returnItemId,
  productId,
  productName,
  baseQuantity,
  createdBy,
}) {
  let remaining = Number(baseQuantity) || 0;
  if (!purchaseInvoiceId || remaining <= 0) return [];

  const received = await client.query(
    `SELECT a.batch_id,
 pb.expiry_date,
 pb.created_at,
 pb.quantity_base AS stock_base,
 SUM(a.quantity_base)::numeric AS received_base
 FROM inventory_batch_allocations a
 JOIN product_batches pb ON pb.id = a.batch_id
 WHERE a.tenant_id = $1
 AND a.source_type = 'purchase'
 AND a.source_id = $2
 AND a.direction = 'receive'
 AND a.product_id = $3
 GROUP BY a.batch_id, pb.expiry_date, pb.created_at, pb.quantity_base
 ORDER BY pb.created_at ASC, pb.expiry_date ASC`,
    [tenantId, purchaseInvoiceId, productId]
  );

  if (received.rows.length === 0) return [];

  const returned = await client.query(
    `SELECT a.batch_id, SUM(a.quantity_base)::numeric AS returned_base
 FROM inventory_batch_allocations a
 JOIN returns r ON r.id = a.source_id
 WHERE a.tenant_id = $1
 AND a.source_type = 'purchase_return'
 AND a.direction = 'consume'
 AND r.type = 'purchase_return'
 AND r.purchase_invoice_id = $2
 AND a.product_id = $3
 AND (r.status = 'approved' OR r.id = $4)
 GROUP BY a.batch_id`,
    [tenantId, purchaseInvoiceId, productId, returnId]
  );

  const returnedMap = new Map(
    returned.rows.map((row) => [row.batch_id, Number(row.returned_base) || 0])
  );

  const allocations = [];

  for (const batch of received.rows) {
    if (remaining <= 1e-9) break;

    const receivedBase = Number(batch.received_base) || 0;
    const alreadyReturned = returnedMap.get(batch.batch_id) || 0;
    const availableToReturn = receivedBase - alreadyReturned;
    const stockBase = Number(batch.stock_base) || 0;
    const available = Math.min(availableToReturn, stockBase);

    if (available <= 1e-9) continue;

    const take = Math.min(available, remaining);

    await client.query(
      `UPDATE product_batches
 SET quantity_base = quantity_base - $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
      [take, batch.batch_id, tenantId]
    );

    await client.query(
      `INSERT INTO inventory_batch_allocations
 (tenant_id, organization_id, product_id, batch_id,
 source_type, source_id, source_item_id, direction, quantity_base, created_by)
 VALUES ($1, $2, $3, $4, 'purchase_return', $5, $6, 'consume', $7, $8)`,
      [
        tenantId,
        organizationId,
        productId,
        batch.batch_id,
        returnId,
        returnItemId,
        take,
        createdBy,
      ]
    );

    allocations.push({ batch_id: batch.batch_id, quantity_base: take });
    remaining = round(remaining - take);
  }

  if (remaining > 1e-6) {
    const err = new Error(
      `لا توجد كميات متاحة في شحنات الدواء "${productName || 'الدواء'}" لإرجاعها للمورد`
    );
    err.statusCode = 409;
    err.code = 'purchase_return_batch_unavailable';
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

async function reverseReturnBatchRestorations(client, {
  tenantId,
  returnId,
}) {
  const saleAllocations = await client.query(
    `SELECT batch_id, SUM(quantity_base)::numeric AS quantity_base
 FROM inventory_batch_allocations
 WHERE tenant_id = $1
 AND source_type = 'sale_return'
 AND source_id = $2
 AND direction = 'restore'
 GROUP BY batch_id`,
    [tenantId, returnId]
  );

  const purchaseAllocations = await client.query(
    `SELECT batch_id, SUM(quantity_base)::numeric AS quantity_base
 FROM inventory_batch_allocations
 WHERE tenant_id = $1
 AND source_type = 'purchase_return'
 AND source_id = $2
 AND direction = 'consume'
 GROUP BY batch_id`,
    [tenantId, returnId]
  );

  for (const allocation of saleAllocations.rows) {
    const batch = await client.query(
      `SELECT quantity_base
 FROM product_batches
 WHERE id = $1 AND tenant_id = $2
 FOR UPDATE`,
      [allocation.batch_id, tenantId]
    );
    const available = Number(batch.rows[0]?.quantity_base || 0);
    if (
      !batch.rows.length ||
      available < Number(allocation.quantity_base || 0)
    ) {
      const err = new Error(
        'لا يمكن إلغاء اعتماد المرتجع لأن الكمية المرتجعة تم استخدامها في شحنة'
      );
      err.statusCode = 409;
      err.code = 'returned_batch_consumed';
      throw err;
    }
  }

  for (const allocation of saleAllocations.rows) {
    await client.query(
      `UPDATE product_batches
 SET quantity_base = quantity_base - $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
      [allocation.quantity_base, allocation.batch_id, tenantId]
    );
  }

  for (const allocation of purchaseAllocations.rows) {
    await client.query(
      `UPDATE product_batches
 SET quantity_base = quantity_base + $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
      [allocation.quantity_base, allocation.batch_id, tenantId]
    );
  }

  if (saleAllocations.rows.length > 0 || purchaseAllocations.rows.length > 0) {
    await client.query(
      `DELETE FROM inventory_batch_allocations
 WHERE tenant_id = $1
 AND source_id = $2
 AND (
 (source_type = 'sale_return' AND direction = 'restore')
 OR (source_type = 'purchase_return' AND direction = 'consume')
 )`,
      [tenantId, returnId]
    );
  }
}

async function restoreFreeSaleBatchForReturn(client, {
  tenantId,
  organizationId,
  returnId,
  returnItemId,
  productId,
  productName,
  batchNumber,
  expiryDate,
  baseQuantity,
  createdBy,
}) {
  if (!batchNumber || !expiryDate || baseQuantity <= 0) return [];

  const existing = await client.query(
    `SELECT id, expiry_date::text AS expiry_date
 FROM product_batches
 WHERE tenant_id = $1 AND product_id = $2 AND batch_number = $3
 FOR UPDATE`,
    [tenantId, productId, batchNumber]
  );

  let batchId = existing.rows[0]?.id || null;

  if (batchId) {
    const storedExpiry = String(existing.rows[0].expiry_date).slice(0, 10);
    if (storedExpiry !== expiryDate) {
      const err = new Error(
        `تاريخ انتهاء الشحنة لا يطابق الشحنة "${batchNumber}" للدواء "${productName || ''}"`
      );
      err.statusCode = 409;
      err.code = 'batch_expiry_mismatch';
      throw err;
    }
  } else {
    const created = await client.query(
      `INSERT INTO product_batches
 (tenant_id, organization_id, product_id, batch_number, expiry_date, quantity_base, created_by)
 VALUES ($1, $2, $3, $4, $5, 0, $6)
 RETURNING id`,
      [tenantId, organizationId, productId, batchNumber, expiryDate, createdBy]
    );
    batchId = created.rows[0].id;
  }

  await client.query(
    `UPDATE product_batches
 SET quantity_base = quantity_base + $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
    [baseQuantity, batchId, tenantId]
  );

  await client.query(
    `INSERT INTO inventory_batch_allocations
 (tenant_id, organization_id, product_id, batch_id,
 source_type, source_id, source_item_id, direction, quantity_base, created_by)
 VALUES ($1, $2, $3, $4, 'sale_return', $5, $6, 'restore', $7, $8)`,
    [
      tenantId,
      organizationId,
      productId,
      batchId,
      returnId,
      returnItemId,
      baseQuantity,
      createdBy,
    ]
  );

  return [{ batch_id: batchId, quantity_base: baseQuantity }];
}

async function consumeFreePurchaseBatchForReturn(client, {
  tenantId,
  organizationId,
  returnId,
  returnItemId,
  productId,
  productName,
  batchNumber,
  expiryDate,
  baseQuantity,
  createdBy,
}) {
  if (!batchNumber || !expiryDate || baseQuantity <= 0) return [];

  const batch = await client.query(
    `SELECT id, expiry_date::text AS expiry_date, quantity_base
 FROM product_batches
 WHERE tenant_id = $1 AND product_id = $2 AND batch_number = $3
 FOR UPDATE`,
    [tenantId, productId, batchNumber]
  );

  if (!batch.rows.length) {
    const err = new Error(
      `الشحنة "${batchNumber}" غير موجودة للدواء "${productName || ''}"`
    );
    err.statusCode = 409;
    err.code = 'batch_not_found';
    throw err;
  }

  const storedExpiry = String(batch.rows[0].expiry_date).slice(0, 10);
  if (storedExpiry !== expiryDate) {
    const err = new Error(
      `تاريخ انتهاء الشحنة لا يطابق الشحنة "${batchNumber}"`
    );
    err.statusCode = 409;
    err.code = 'batch_expiry_mismatch';
    throw err;
  }

  const available = Number(batch.rows[0].quantity_base) || 0;
  if (available < baseQuantity) {
    const err = new Error(
      `الكمية غير كافية في الشحنة "${batchNumber}" للدواء "${productName || ''}"`
    );
    err.statusCode = 409;
    err.code = 'insufficient_batch_stock';
    throw err;
  }

  await client.query(
    `UPDATE product_batches
 SET quantity_base = quantity_base - $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3`,
    [baseQuantity, batch.rows[0].id, tenantId]
  );

  await client.query(
    `INSERT INTO inventory_batch_allocations
 (tenant_id, organization_id, product_id, batch_id,
 source_type, source_id, source_item_id, direction, quantity_base, created_by)
 VALUES ($1, $2, $3, $4, 'purchase_return', $5, $6, 'consume', $7, $8)`,
    [
      tenantId,
      organizationId,
      productId,
      batch.rows[0].id,
      returnId,
      returnItemId,
      baseQuantity,
      createdBy,
    ]
  );

  return [{ batch_id: batch.rows[0].id, quantity_base: baseQuantity }];
}

// ───────────────────────────────────────────────
// تطبيق أثر المرتجع (مخزون + ledger + رصيد)
// ───────────────────────────────────────────────
async function applyReturnEffects(client, user, {
  returnId,
  returnNumber,
  returnType,
  accountId,
  accountType,
  total,
  subtotal = 0,
  discount = 0,
  tax = 0,
  date,
  items,
  invoiceId,
  purchaseInvoiceId,
  isPharmacy = false,
}) {
  const tenantId = user.tenant_id;
  const organizationId = user.organization_id || null;
  const finalDate = pickDate(date);
  const isSalesReturn = returnType === 'sales_return';
  const netAmount = Number(subtotal || 0) - Number(discount || 0);
  const taxAmount = Number(tax || 0);
  const taxRate = netAmount > 0 ? (taxAmount / netAmount) * 100 : 0;

  // 1) المخزون + إرجاع كميات الشحنات
  for (const item of items) {
    if (!item.product_id || !item.unit_id) continue;

    let batchId = null;

    if (isSalesReturn && invoiceId) {
      const factor = await factorOf(client, item.product_id, item.unit_id);
      const baseQuantity = round(
        Math.abs(Number(item.quantity || 0)) * factor
      );
      const allocations = await restoreSaleBatchesForReturn(client, {
        tenantId,
        organizationId,
        invoiceId,
        returnId,
        returnItemId: item.id,
        productId: item.product_id,
        productName: item.product_name,
        baseQuantity,
        createdBy: user.sub,
      });
      if (allocations.length === 1) {
        batchId = allocations[0].batch_id;
      }
    } else if (!isSalesReturn && purchaseInvoiceId) {
      const factor = await factorOf(client, item.product_id, item.unit_id);
      const baseQuantity = round(
        Math.abs(Number(item.quantity || 0)) * factor
      );
      const allocations = await consumePurchaseBatchesForReturn(client, {
        tenantId,
        organizationId,
        purchaseInvoiceId,
        returnId,
        returnItemId: item.id,
        productId: item.product_id,
        productName: item.product_name,
        baseQuantity,
        createdBy: user.sub,
      });
      if (allocations.length === 1) {
        batchId = allocations[0].batch_id;
      }
    } else if (
      isSalesReturn &&
      item.batch_number &&
      item.expiry_date
    ) {
      const factor = await factorOf(client, item.product_id, item.unit_id);
      const baseQuantity = round(
        Math.abs(Number(item.quantity || 0)) * factor
      );
      const allocations = await restoreFreeSaleBatchForReturn(client, {
        tenantId,
        organizationId,
        returnId,
        returnItemId: item.id,
        productId: item.product_id,
        productName: item.product_name,
        batchNumber: item.batch_number,
        expiryDate: String(item.expiry_date).slice(0, 10),
        baseQuantity,
        createdBy: user.sub,
      });
      if (allocations.length === 1) {
        batchId = allocations[0].batch_id;
      }
    } else if (
      !isSalesReturn &&
      item.batch_number &&
      item.expiry_date
    ) {
      const factor = await factorOf(client, item.product_id, item.unit_id);
      const baseQuantity = round(
        Math.abs(Number(item.quantity || 0)) * factor
      );
      const allocations = await consumeFreePurchaseBatchForReturn(client, {
        tenantId,
        organizationId,
        returnId,
        returnItemId: item.id,
        productId: item.product_id,
        productName: item.product_name,
        batchNumber: item.batch_number,
        expiryDate: String(item.expiry_date).slice(0, 10),
        baseQuantity,
        createdBy: user.sub,
      });
      if (allocations.length === 1) {
        batchId = allocations[0].batch_id;
      }
    }

    const itemFactor =
      Number(item.conversion_factor) > 0
        ? Number(item.conversion_factor)
        : await factorOf(client, item.product_id, item.unit_id);
    const itemBaseCost =
      Number(item.base_unit_cost) > 0
        ? Number(item.base_unit_cost)
        : Number(item.cost || item.price || 0) / Math.max(itemFactor, 0.0001);

    await applyInventoryCostMovement({
      client,
      tenantId,
      productId: item.product_id,
      baseQuantityDelta: isSalesReturn
        ? Math.abs(Number(item.quantity || 0)) * itemFactor
        : -Math.abs(Number(item.quantity || 0)) * itemFactor,
      baseUnitCost: itemBaseCost,
    });

    await recordMovement(client, {
      tenantId,
      organizationId,
      productId: item.product_id,
      productName: item.product_name,
      unitId: item.unit_id,
      changeAmount: isSalesReturn
        ? Math.abs(Number(item.quantity || 0))
        : -Math.abs(Number(item.quantity || 0)),
      entryType: returnType,
      reason: isSalesReturn ? 'مرتجع مبيعات' : 'مرتجع مشتريات',
      referenceId: returnId,
      referenceNumber: returnNumber,
      unitCost: Number(item.cost || item.price || 0),
      baseUnitCost: itemBaseCost,
      createdBy: user.sub,
      createdByName: user.email,
      date: finalDate,
      batchId,
      notificationLink: isPharmacy
        ? isSalesReturn
          ? '/pharmacy/returns'
          : '/pharmacy/purchase-returns'
        : '/store/returns',
    });
  }

  // 2) Ledger + cache
  if (accountId && Number(total) > 0) {
    const debit = isSalesReturn ? 0 : Number(total);
    const credit = isSalesReturn ? Number(total) : 0;

    await client.query(
      `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type,
 entry_type, reference_id, reference_number,
 debit, credit, description, entry_date, metadata,
 tax_amount, tax_rate, subtotal)
 VALUES ($1,$2,$3,$4,'return',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        tenantId, organizationId,
        accountId, accountType,
        returnId, returnNumber,
        debit, credit,
        `${isSalesReturn ? 'مرتجع مبيعات' : 'مرتجع مشتريات'}${returnNumber}`,
        finalDate,
        JSON.stringify({ return_type: returnType }),
        -taxAmount,
        taxRate,
        -netAmount,
      ]
    );

    await refreshAccountBalance(client, { tenantId, accountId, accountType });
  }

  return finalDate;
}

// ───────────────────────────────────────────────
// إعادة بناء رصيد الحساب من الـ ledger (المصدر)
// ───────────────────────────────────────────────
async function refreshAccountBalance(client, { tenantId, accountId, accountType }) {
  const isCustomer = accountType === 'customer';
  const sign = isCustomer ? 'debit - credit' : 'credit - debit';
  const table = isCustomer ? 'customers' : 'suppliers';

  await client.query(
    `SELECT id FROM ${table}
      WHERE id = $1 AND tenant_id = $2
      FOR UPDATE`,
    [accountId, tenantId]
  );
  await client.query(
    `UPDATE ${table}
 SET balance = COALESCE(
 (SELECT COALESCE(SUM(${sign}), 0)
 FROM ledger_entries
 WHERE tenant_id = $1 AND account_id = $2 AND account_type = $3),
 0
 ), updated_at = NOW()
 WHERE id = $2 AND tenant_id = $1`,
    [tenantId, accountId, accountType]
  );

  const res = await client.query(
    `SELECT balance FROM ${table} WHERE id = $1 AND tenant_id = $2`,
    [accountId, tenantId]
  );
  return Number(res.rows[0]?.balance || 0);
}

// ───────────────────────────────────────────────
// جلب مرتجع كامل (رأس + بنود + رصيد)
// ───────────────────────────────────────────────
async function fetchReturnFull(client, { tenantId, id }) {
  const headerRes = await client.query(
    `SELECT * FROM returns WHERE id = $1 AND tenant_id = $2`,
    [id, tenantId]
  );
  if (headerRes.rows.length === 0) return null;

  const itemsRes = await client.query(
    `SELECT * FROM return_items WHERE return_id = $1 ORDER BY created_at`,
    [id]
  );

  const row = headerRes.rows[0];
  const isSales = row.type === 'sales_return';
  const accountId = isSales ? row.customer_id : row.supplier_id;
  const accountType = isSales ? 'customer' : 'supplier';
  const table = isSales ? 'customers' : 'suppliers';

  let balanceAfter = null;
  if (accountId) {
    const balRes = await client.query(
      `SELECT balance FROM ${table} WHERE id = $1 AND tenant_id = $2`,
      [accountId, tenantId]
    );
    balanceAfter = Number(balRes.rows[0]?.balance ?? 0);
  }

  return {
    ...row,
    return_items: itemsRes.rows,
    [`${accountType}_balance_after`]: balanceAfter,
  };
}

// ═══════════════════════════════════════════════
//  GET /api/returns/rls/list
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const { type, status, limit = 200 } = req.query;

    let whereClause = 'WHERE 1=1';
    const params = [];

    if (type) {
      params.push(type);
      whereClause += ` AND r.type = $${params.length}`;
    }
    if (status) {
      params.push(status);
      whereClause += ` AND r.status = $${params.length}`;
    }

    params.push(Math.min(parseInt(limit) || 200, 500));

    const result = await queryAsUser(
      user,
      `SELECT r.*,
 COALESCE((SELECT json_agg(ri ORDER BY ri.created_at)
 FROM return_items ri WHERE ri.return_id = r.id), '[]'::json) AS return_items
 FROM returns r
${whereClause}
 ORDER BY r.created_at DESC
 LIMIT $${params.length}`,
      params
    );

    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /returns/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/returns/rls/returnable/:invoiceId
//  B6: الكمية المتبقية القابلة للإرجاع لكل بند
//  (المباع − المرتجعات غير المرفوضة)
// ═══════════════════════════════════════════════
router.get('/rls/returnable/:invoiceId', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const { invoiceId } = req.params;
    const type = req.query.type === 'purchase_return' ? 'purchase_return' : 'sales_return';
    const isSales = type === 'sales_return';

    const itemsTable = isSales ? 'sales_invoice_items' : 'purchase_invoice_items';
    const sourceColumn = isSales ? 'invoice_id' : 'purchase_invoice_id';
    const priceColumn = isSales ? 'price' : 'cost';

    const sold = await queryAsUser(
      user,
      `SELECT product_id,
 MAX(product_name) AS product_name,
 unit_id,
 MAX(unit_name) AS unit_name,
 SUM(quantity)::numeric AS sold_qty,
 MAX(${priceColumn})::numeric AS price
 FROM ${itemsTable}
 WHERE invoice_id = $1
 GROUP BY product_id, unit_id`,
      [invoiceId]
    );

    const returned = await queryAsUser(
      user,
      `SELECT ri.product_id, ri.unit_id, SUM(ri.quantity)::numeric AS returned_qty
 FROM return_items ri
 JOIN returns r ON r.id = ri.return_id
 WHERE r.${sourceColumn}= $1
 AND r.type = $2
 AND r.status <> 'rejected'
 GROUP BY ri.product_id, ri.unit_id`,
      [invoiceId, type]
    );

    const returnedMap = new Map(
      returned.rows.map((r) => [`${r.product_id}::${r.unit_id || ''}`, Number(r.returned_qty) || 0])
    );

    const data = sold.rows.map((row) => {
      const key = `${row.product_id}::${row.unit_id || ''}`;
      const soldQty = Number(row.sold_qty) || 0;
      const returnedQty = returnedMap.get(key) || 0;
      return {
        product_id: row.product_id,
        product_name: row.product_name,
        unit_id: row.unit_id,
        unit_name: row.unit_name,
        price: Number(row.price) || 0,
        sold_quantity: soldQty,
        returned_quantity: returnedQty,
        returnable_quantity: Math.max(0, soldQty - returnedQty),
      };
    });

    res.json({ ok: true, invoice_id: invoiceId, type, data });
  } catch (err) {
    console.error('GET /returns/rls/returnable error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/returns/rls/:id
// ═══════════════════════════════════════════════
router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT r.*,
 COALESCE((SELECT json_agg(ri ORDER BY ri.created_at)
 FROM return_items ri WHERE ri.return_id = r.id), '[]'::json) AS return_items
 FROM returns r WHERE r.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'return_not_found' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /returns/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/returns/rls — إنشاء (ذرّي)
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, requireReturnPermission(), idempotencyMiddleware, async (req, res) => {
  const client = await pool.connect();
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
      return_number,
      type = 'sales_return',
      invoice_id,
      purchase_invoice_id,
      customer_id,
      supplier_id,
      customer_name,
      supplier_name,
      reason,
      status,
      date,
      notes,
      items: rawItems,
    } = req.body;

    requireUuid(invoice_id, 'invoice_id');
    requireUuid(purchase_invoice_id, 'purchase_invoice_id');
    requireUuid(customer_id, 'customer_id');
    requireUuid(supplier_id, 'supplier_id');

    if (!return_number) {
      return res.status(400).json({ ok: false, error: 'return_number_required' });
    }
    if (!RETURN_TYPES.includes(type)) {
      return res.status(400).json({ ok: false, error: 'invalid_return_type' });
    }
    // لا اعتماد عند الإنشاء — يُنشأ مسودة دائمًا
    if (status && status !== 'pending') {
      return res.status(400).json({
        ok: false,
        error: 'status_not_allowed_on_create',
        message: 'يُنشأ المرتجع مسودة (pending) ويُعتمد عبر /status',
      });
    }

    const isSales = type === 'sales_return';
    const accountId = isSales ? customer_id : supplier_id;

    const items = normalizeItems(rawItems);
    const isFreeReturn = isSales ? !invoice_id : !purchase_invoice_id;

    // Free pharmacy returns have no source invoice; require explicit batch data
    // so the returned stock remains traceable.
    if (isPharmacy && isFreeReturn) {
      for (const item of items) {
        if (!item.batch_number) {
          throw badRequest(
            'batch_number_required',
            'رقم التشغيلة مطلوب في المرتجع الحر'
          );
        }
        if (!isValidBatchExpiry(item.expiry_date)) {
          throw badRequest(
            'invalid_batch_expiry',
            'تاريخ انتهاء الشحنة غير صالح في المرتجع الحر'
          );
        }
      }
    }

    // الإجماليات من الخادم فقط
    const missingDiscountPercent =
      req.body.discount_percent === undefined ||
      req.body.discount_percent === null ||
      req.body.discount_percent === '';
    const missingTaxPercent =
      req.body.tax_percent === undefined ||
      req.body.tax_percent === null ||
      req.body.tax_percent === '';
    let totalsBody = req.body;

    if (missingDiscountPercent || missingTaxPercent) {
      const fallback = await loadSourceInvoicePercents(
        user,
        type,
        invoice_id,
        purchase_invoice_id
      );
      if (fallback) {
        totalsBody = {
          ...req.body,
          ...(missingDiscountPercent
            ? { discount_percent: fallback.discount_percent }
            : {}),
          ...(missingTaxPercent
            ? { tax_percent: fallback.tax_percent }
            : {}),
        };
      }
    }

    let totals;
    try {
      totals = computeReturnTotals(items, totalsBody);
    } catch (calcErr) {
      return res.status(calcErr.statusCode || 400).json({
        ok: false,
        error: calcErr.code || 'invalid_return',
        message: calcErr.message,
        ...(calcErr.details && { details: calcErr.details }),
      });
    }

    const finalDate = pickDate(date);

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);
    await assertPeriodOpen(client, tenantId, finalDate);

    // منع الإرجاع الزائد
    await assertNoOverReturn(client, user, {
      type,
      invoiceId: invoice_id,
      purchaseInvoiceId: purchase_invoice_id,
      items,
    });

    await resolveReturnItemCosts(client, tenantId, {
      type,
      invoiceId: invoice_id,
      purchaseInvoiceId: purchase_invoice_id,
      items: totals.items,
    });
    const returnCostTotal = money(
      totals.items.reduce(
        (sum, item) => sum + (Number(item.cost_total) || 0),
        0
      )
    );
    const returnProfit = money(
      (Number(totals.subtotal) || 0) -
        (Number(totals.discount_amount) || 0) -
        returnCostTotal
    );

    // 1) الرأس
    const headerRes = await client.query(
      `INSERT INTO returns
 (return_number, type, invoice_id, purchase_invoice_id,
 customer_id, supplier_id, customer_name, supplier_name,
 subtotal, discount, tax, total, reason, status, date, notes,
 tenant_id, organization_id, cost_total, profit)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
 RETURNING *`,
      [
        return_number,
        type,
        invoice_id || null,
        purchase_invoice_id || null,
        customer_id || null,
        supplier_id || null,
        customer_name || null,
        supplier_name || null,
        totals.subtotal,
        totals.discount_amount,
        totals.tax_amount,
        totals.total,
        reason || null,
        'pending',
        finalDate,
        notes || null,
        tenantId,
        user.organization_id || null,
        returnCostTotal,
        returnProfit,
      ]
    );
    const returnRow = headerRes.rows[0];

    // 2) البنود (بإجمالي السطر المحسوب على الخادم)
    for (const item of totals.items) {
      await client.query(
        `INSERT INTO return_items
 (return_id, product_id, product_name, quantity, price, total, reason,
 unit_id, tenant_id, organization_id, batch_number, expiry_date,
 conversion_factor, base_quantity, cost, base_unit_cost, cost_total)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          returnRow.id,
          item.product_id,
          item.product_name,
          item.quantity,
          money(item.price),
          money(item.line_total),
          item.reason,
          item.unit_id,
          tenantId,
          user.organization_id || null,
          item.batch_number || null,
          item.expiry_date || null,
          item.conversion_factor,
          item.base_quantity,
          item.cost,
          item.base_unit_cost,
          item.cost_total,
        ]
      );
    }

    await client.query('COMMIT');

    await req.audit({
      action: 'create',
      tableName: 'returns',
      recordId: returnRow.id,
      newData: returnRow,
    });

    try {
      await notifyAdmins({
        tenantId,
        organizationId: user.organization_id || null,
        title: isSales ? 'مرتجع مبيعات جديد' : 'مرتجع مشتريات جديد',
        message: `${return_number}—${Number(totals.total).toFixed(2)}ج.م — pending`,
        type: 'info',
        link: isPharmacy
          ? isSales
            ? '/pharmacy/returns'
            : '/pharmacy/purchase-returns'
          : '/store/returns',
      });
    } catch (notifErr) {
      console.warn('Notification failed (non-fatal):', notifErr.message);
    }

    const full = await queryAsUser(
      user,
      `SELECT r.*,
 COALESCE((SELECT json_agg(ri ORDER BY ri.created_at)
 FROM return_items ri WHERE ri.return_id = r.id), '[]'::json) AS return_items
 FROM returns r WHERE r.id = $1`,
      [returnRow.id]
    );

    res.status(201).json({ ok: true, data: full.rows[0], totals });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /returns/rls error:', err.message);

    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'return_number_exists' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code,
        message: err.message,
        ...(err.field && { field: err.field }),
        ...(err.details && { details: err.details }),
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/returns/rls/:id — تعديل المسودات فقط
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, requireAnyPermission(['sales_return', 'purchase_return']), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;

    const { status } = req.body;
    if (status !== undefined) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_status_transition',
        message: 'تغيير الحالة عبر /status فقط',
      });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);

    // قفل الصف
    const currentRes = await client.query(
      `SELECT * FROM returns WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (currentRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'return_not_found' });
    }

    const current = currentRes.rows[0];
    await assertPeriodOpen(client, tenantId, date || current.date);
    if (current.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'not_editable',
        message: 'لا يمكن تعديل مرتجع معتمد أو مرفوض — استخدم /status',
      });
    }

    const {
      invoice_id, purchase_invoice_id, customer_id, supplier_id,
      customer_name, supplier_name, reason, date, notes, items: rawItems,
    } = req.body;

    const nextType = req.body.type || current.type;
    if (!RETURN_TYPES.includes(nextType)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ ok: false, error: 'invalid_return_type' });
    }

    // الإجماليات من البنود الجديدة (أو القديمة إن لم تُمرَّر)
    let totals = null;
    let items = null;
    if (rawItems !== undefined) {
      items = normalizeItems(rawItems);
      try {
        totals = computeReturnTotals(items, req.body);
      } catch (calcErr) {
        await client.query('ROLLBACK');
        return res.status(calcErr.statusCode || 400).json({
          ok: false,
          error: calcErr.code || 'invalid_return',
          message: calcErr.message,
          ...(calcErr.details && { details: calcErr.details }),
        });
      }
    }

    const nextInvoiceId = invoice_id !== undefined ? invoice_id : current.invoice_id;
    const nextPurchaseInvoiceId =
      purchase_invoice_id !== undefined ? purchase_invoice_id : current.purchase_invoice_id;

    let returnCostTotal = null;
    let returnProfit = null;

    if (items) {
      await assertNoOverReturn(client, user, {
        type: nextType,
        invoiceId: nextInvoiceId,
        purchaseInvoiceId: nextPurchaseInvoiceId,
        currentReturnId: current.id,
        items,
      });

      await resolveReturnItemCosts(client, tenantId, {
        type: nextType,
        invoiceId: nextInvoiceId,
        purchaseInvoiceId: nextPurchaseInvoiceId,
        items: totals.items,
      });
      returnCostTotal = money(
        totals.items.reduce(
          (sum, item) => sum + (Number(item.cost_total) || 0),
          0
        )
      );
      returnProfit = money(
        (Number(totals.subtotal) || 0) -
          (Number(totals.discount_amount) || 0) -
          returnCostTotal
      );
    }

    const updateRes = await client.query(
      `UPDATE returns SET
 type = $1,
 invoice_id = $2,
 purchase_invoice_id = $3,
 customer_id = COALESCE($4, customer_id),
 supplier_id = COALESCE($5, supplier_id),
 customer_name = COALESCE($6, customer_name),
 supplier_name = COALESCE($7, supplier_name),
 reason = COALESCE($8, reason),
 date = COALESCE($9, date),
 notes = COALESCE($10, notes),
 subtotal = COALESCE($11, subtotal),
 discount = COALESCE($12, discount),
 tax = COALESCE($13, tax),
 total = COALESCE($14, total),
 cost_total = COALESCE($15, cost_total),
 profit = COALESCE($16, profit),
 updated_at = NOW()
 WHERE id = $17 AND tenant_id = $18
 RETURNING *`,
      [
        nextType,
        nextInvoiceId || null,
        nextPurchaseInvoiceId || null,
        customer_id || null,
        supplier_id || null,
        customer_name || null,
        supplier_name || null,
        reason || null,
        date || null,
        notes || null,
        totals ? totals.subtotal : null,
        totals ? totals.discount_amount : null,
        totals ? totals.tax_amount : null,
        totals ? totals.total : null,
        returnCostTotal,
        returnProfit,
        current.id,
        tenantId,
      ]
    );

    // استبدال البنود
    if (items) {
      await client.query(`DELETE FROM return_items WHERE return_id = $1`, [current.id]);
      for (const item of totals.items) {
        await client.query(
          `INSERT INTO return_items
 (return_id, product_id, product_name, quantity, price, total, reason,
 unit_id, tenant_id, organization_id, conversion_factor, base_quantity,
 cost, base_unit_cost, cost_total)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            current.id,
            item.product_id,
            item.product_name,
            item.quantity,
            money(item.price),
            money(item.line_total),
            item.reason,
            item.unit_id,
            tenantId,
            user.organization_id || null,
            item.conversion_factor,
            item.base_quantity,
            item.cost,
            item.base_unit_cost,
            item.cost_total,
          ]
        );
      }
    }

    await client.query('COMMIT');

    await req.audit({
      action: 'update',
      tableName: 'returns',
      recordId: current.id,
      oldData: current,
      newData: updateRes.rows[0],
    });

    const full = await fetchReturnFull(client, { tenantId, id: current.id });
    res.json({ ok: true, data: full, ...(totals && { totals }) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /returns/rls error:', err.message);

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
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/returns/rls/:id/status — ذرّي + idempotent
// ═══════════════════════════════════════════════
router.put('/rls/:id/status', optionalAuth, requireAnyPermission(['sales_return', 'purchase_return']), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      client.release();
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;
    if (!tenantId) {
      client.release();
      return res.status(400).json({ ok: false, error: 'tenant_id required' });
    }

    const pharmacyAccess = await resolvePharmacyAccess(user);
    const isPharmacy = pharmacyAccess.allowed === true;

    const { status } = req.body;
    if (!STATUSES.includes(status)) {
      client.release();
      return res.status(400).json({ ok: false, error: 'invalid_status' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);

    // قفل الصف
    const fetchRes = await client.query(
      `SELECT * FROM returns WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (fetchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'return_not_found' });
    }

    const returnData = fetchRes.rows[0];
    const previousStatus = returnData.status;

    // idempotent
    if (previousStatus === status) {
      await client.query('COMMIT');
      return res.json({ ok: true, data: returnData, unchanged: true });
    }

    // انتقالات مسموحة: pendingapproved, pending→rejected, approved→rejected
    const allowedTransitions = {
      pending: ['approved', 'rejected'],
      approved: ['pending', 'rejected'],
      rejected: [],
    };
    if (!allowedTransitions[previousStatus]?.includes(status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'invalid_status_transition',
        message: `لا يمكن الانتقال من${previousStatus}إلى${status}`,
      });
    }

    if (status === 'approved') {
      await assertPeriodOpen(client, tenantId, returnData.date);
    }
    if (previousStatus === 'approved' && status !== 'approved') {
      await assertPeriodOpen(client, tenantId, todayLocal());
    }

    const itemsRes = await client.query(
      `SELECT * FROM return_items WHERE return_id = $1`,
      [req.params.id]
    );
    const items = itemsRes.rows;

    if (status === 'approved' && items.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ ok: false, error: 'items_required' });
    }

    const isSalesReturn = returnData.type === 'sales_return';
    const accountId = isSalesReturn ? returnData.customer_id : returnData.supplier_id;
    const accountType = isSalesReturn ? 'customer' : 'supplier';

    if (status === 'approved' && Number(returnData.total) <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        ok: false,
        error: 'missing_account_or_total',
        message: 'المرتجع بحاجة إلى إجمالي أكبر من صفر للاعتماد',
      });
    }

    // Pharmacy walk-in sales may have no customer account. The stock and batch
    // effect is still valid, while the customer ledger entry is skipped.
    if (
      status === 'approved' &&
      !accountId &&
      !(isPharmacy && isSalesReturn)
    ) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        ok: false,
        error: 'missing_account_or_total',
        message: 'المرتجع بحاجة إلى حساب وإجمالي أكبر من صفر للاعتماد',
      });
    }

    // ─── pending → approved ───
    if (previousStatus !== 'approved' && status === 'approved') {
      await assertNoOverReturn(client, user, {
        type: returnData.type,
        invoiceId: returnData.invoice_id,
        purchaseInvoiceId: returnData.purchase_invoice_id,
        // استثناء المرتجع نفسه من حساب "المُرتجع سابقًا" (وإلا يُحسب مرتين)
        currentReturnId: returnData.id,
        items,
      });

      await applyReturnEffects(client, user, {
        returnId: returnData.id,
        returnNumber: returnData.return_number,
        returnType: returnData.type,
        accountId,
        accountType,
        total: returnData.total,
        subtotal: returnData.subtotal,
        discount: returnData.discount,
        tax: returnData.tax,
        date: returnData.date,
        items,
        invoiceId: returnData.invoice_id,
        purchaseInvoiceId: returnData.purchase_invoice_id,
        isPharmacy,
      });
    }

    // ─── approved → pending/rejected (عكس) ───
    if (previousStatus === 'approved' && status !== 'approved') {
      for (const item of items) {
        if (!item.product_id || !item.unit_id) continue;

        const itemFactor =
          Number(item.conversion_factor) > 0
            ? Number(item.conversion_factor)
            : await factorOf(client, item.product_id, item.unit_id);
        const itemBaseCost =
          Number(item.base_unit_cost) > 0
            ? Number(item.base_unit_cost)
            : Number(item.cost || item.price || 0) / Math.max(itemFactor, 0.0001);

        await applyInventoryCostMovement({
          client,
          tenantId,
          productId: item.product_id,
          baseQuantityDelta: isSalesReturn
            ? -Math.abs(Number(item.quantity || 0)) * itemFactor
            : Math.abs(Number(item.quantity || 0)) * itemFactor,
          baseUnitCost: itemBaseCost,
        });

        await recordMovement(client, {
          tenantId,
          organizationId: user.organization_id || null,
          productId: item.product_id,
          productName: item.product_name,
          unitId: item.unit_id,
          changeAmount: isSalesReturn
            ? -Math.abs(Number(item.quantity || 0))
            : Math.abs(Number(item.quantity || 0)),
          entryType: 'adjustment',
          reason: `إلغاء اعتماد المرتجع${returnData.return_number}`,
          referenceId: returnData.id,
          referenceNumber: `${returnData.return_number}-REVERSE`,
          unitCost: Number(item.cost || item.price || 0),
          baseUnitCost: itemBaseCost,
          createdBy: user.sub,
          createdByName: user.email,
          date: todayLocal(),
          allowNegative: false,
        });
      }

      await reverseReturnBatchRestorations(client, {
        tenantId,
        returnId: returnData.id,
      });

      if (accountId && Number(returnData.total) > 0) {
        const debit = isSalesReturn ? Number(returnData.total) : 0;
        const credit = isSalesReturn ? 0 : Number(returnData.total);
        const netAmount = Number(returnData.subtotal || 0) - Number(returnData.discount || 0);
        const taxAmount = Number(returnData.tax || 0);
        const taxRate = netAmount > 0 ? (taxAmount / netAmount) * 100 : 0;

        await client.query(
          `INSERT INTO ledger_entries
 (tenant_id, organization_id, account_id, account_type,
 entry_type, reference_id, reference_number,
 debit, credit, description, entry_date, metadata,
 tax_amount, tax_rate, subtotal)
 VALUES ($1,$2,$3,$4,'return',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            tenantId, user.organization_id || null,
            accountId, accountType,
            returnData.id,
            `${returnData.return_number}-REVERSE`,
            debit, credit,
            `إلغاء اعتماد المرتجع${returnData.return_number}`,
            todayLocal(),
            JSON.stringify({ reversal: true, return_type: returnData.type }),
            taxAmount,
            taxRate,
            netAmount,
          ]
        );

        await refreshAccountBalance(client, { tenantId, accountId, accountType });
      }
    }

    const updateRes = await client.query(
      `UPDATE returns SET status = $1, updated_at = NOW()
 WHERE id = $2 AND tenant_id = $3 RETURNING *`,
      [status, req.params.id, tenantId]
    );

    // الخزينة: أثر اعتماد/إلغاء اعتماد المرتجع
    if (Number(returnData.total) > 0) {
      const isSales = returnData.type === 'sales_return';
      if (status === 'approved' && previousStatus !== 'approved') {
        await postTreasuryEntry(client, {
          tenantId,
          userId: user.sub,
          type: isSales ? 'payment' : 'receipt',
          amount: Number(returnData.total),
          method: 'cash',
          partyType: isSales ? 'customer' : 'supplier',
          partyId: returnData.customer_id || returnData.supplier_id || null,
          reference: returnData.return_number,
          description: `${isSales ? 'استرداد' : 'استلام'}مرتجع${returnData.return_number}`,
          sourceType: 'return',
          sourceId: returnData.id,
          sourceKey: `refund-${crypto.randomUUID()}`,
        });
      } else if (previousStatus === 'approved' && status !== 'approved') {
        await postTreasuryEntry(client, {
          tenantId,
          userId: user.sub,
          type: isSales ? 'receipt' : 'payment',
          amount: Number(returnData.total),
          method: 'cash',
          partyType: isSales ? 'customer' : 'supplier',
          partyId: returnData.customer_id || returnData.supplier_id || null,
          reference: `${returnData.return_number}-REVERSE`,
          description: `عكس أثر مرتجع${returnData.return_number}`,
          sourceType: 'return',
          sourceId: returnData.id,
          sourceKey: `refund_reverse-${crypto.randomUUID()}`,
        });
      }
    }

    await client.query('COMMIT');

    await req.audit({
      action: 'update-status',
      tableName: 'returns',
      recordId: req.params.id,
      oldData: { status: previousStatus },
      newData: { status },
    });

    try {
      const isApproved = status === 'approved';
      const isRejected = status === 'rejected';
      const returnTypeLabel = isSalesReturn ? 'مرتجع مبيعات' : 'مرتجع مشتريات';
      await notifyAdmins({
        tenantId,
        organizationId: user.organization_id || null,
        title: isApproved
          ? `اعتماد${returnTypeLabel}`
          : isRejected
          ? `إلغاء${returnTypeLabel}`
          : `إعادة${returnTypeLabel}إلى المسودة`,
        message: `${returnData.return_number}—${Number(returnData.total || 0).toFixed(2)}ج.م`,
        type: isApproved ? 'success' : isRejected ? 'error' : 'info',
        link: isPharmacy
          ? isSalesReturn
            ? '/pharmacy/returns'
            : '/pharmacy/purchase-returns'
          : '/store/returns',
      });
    } catch (notifErr) {
      console.warn('Notification failed (non-fatal):', notifErr.message);
    }

    const full = await fetchReturnFull(client, { tenantId, id: req.params.id });
    res.json({ ok: true, data: full || updateRes.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /returns/rls/:id/status error:', err.message);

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
//  DELETE /api/returns/rls/:id — المسودات فقط
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, requireAnyPermission(['sales_return', 'purchase_return']), async (req, res) => {
  const client = await pool.connect();
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }
    const tenantId = user.tenant_id;

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

    const currentRes = await client.query(
      `SELECT * FROM returns WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (currentRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'return_not_found' });
    }
    const current = currentRes.rows[0];

    // لا حذف لمرتجع معتمد — استخدم /status لإلغائه
    if (current.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'use_cancel',
        message: 'لا يمكن حذف مرتجع معتمد — ألغِ اعتماده أولًا عبر /status',
      });
    }

    await client.query(`DELETE FROM return_items WHERE return_id = $1`, [current.id]);
    await client.query(`DELETE FROM returns WHERE id = $1 AND tenant_id = $2`, [current.id, tenantId]);

    await client.query('COMMIT');

    await req.audit({
      action: 'delete',
      tableName: 'returns',
      recordId: current.id,
      oldData: current,
    });

    res.json({ ok: true, deleted: current });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('DELETE /returns/rls error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

module.exports = router;
