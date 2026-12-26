// ═══════════════════════════════════════════════════════════════
//  src/routes/purchaseInvoices.js  —  v2 (الجولة 3)
//  فواتير المشتريات + الأصناف + Ledger + Stock
//
//  ✅ الإجماليات من البنود (نسب discount_percent/tax_percent)
//  ✅ previous_balance من DB (لا من العميل)
//  ✅ line_total من المحرّك
//  ✅ تكلفة البند تُحدّث product_units.cost (آخر تكلفة)
//  ✅ PUT paid ⇒ قيد + إعادة رصيد المورد
//  ✅ PUT cancelled ⇒ عكس مخزون + قيد عكسي
//  ✅ DELETE ⇒ عكس كامل ثم حذف
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { requirePermission } = require('../middleware/permissions');
const { recordMovement } = require('../services/inventorySync');
const { notifyAdmins } = require('../services/notificationService');
const { postTreasuryEntry, reverseTreasuryForSource, syncTreasuryToAmount } = require('../services/treasuryPosting');
const { computeTotals, money, badRequest } = require('../utils/money');
const { sendDbError } = require('../utils/dbErrorResponse');
const { deriveInvoicePercentages } = require('../utils/invoicePercent');
const { resolvePharmacyAccess } = require('../services/pharmacy/access');

const router = express.Router();
router.use(auditMiddleware);

// 🔁 أثناء الترحيل: الواجهة ترسل النسب داخل discount/tax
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

function isValidIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validatePharmacyPurchaseBatches(items) {
  for (const item of items) {
    if (!item.product_id || !item.unit_id) continue;

    if (!item.batch_number || !String(item.batch_number).trim()) {
      throw badRequest(
        'batch_number_required',
        'رقم التشغيلة مطلوب لكل دواء في فاتورة الشراء'
      );
    }
    if (!isValidIsoDate(item.expiry_date)) {
      throw badRequest('invalid_batch_expiry', 'تاريخ انتهاء الشحنة غير صالح');
    }

    item.batch_number = String(item.batch_number).trim();
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireUuid(value, field) {
  if (!value) return null;
  if (!UUID_RE.test(String(value))) {
    const e = new Error(`معرّف غير صالح: ${field}`);
    e.statusCode = 400;
    e.code = 'invalid_identifier';
    e.field = field;
    throw e;
  }
  return value;
}

// ───────────────────────────────────────────────
//  🔎 بيانات الوحدات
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
      `SELECT pu.cost, pu.retail_price, u.name AS unit_name
       FROM product_units pu
       LEFT JOIN units u ON u.id = pu.unit_id
       WHERE pu.product_id = $1 AND pu.unit_id = $2 AND pu.tenant_id = $3`,
      [item.product_id, item.unit_id, tenantId]
    );

    const row = res.rows[0];
    map.set(key, {
      exists: Boolean(row),
      unit_name: row?.unit_name || null,
      cost: row ? Number(row.cost) || 0 : 0,
      retail_price: row ? Number(row.retail_price) || 0 : 0,
    });
  }

  return map;
}

// ───────────────────────────────────────────────
//  📦 تجهيز بنود الشراء (price = cost)
// ───────────────────────────────────────────────
function prepareItems(rawItems, unitMeta) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw badRequest('items_required', 'الفاتورة تحتاج بندًا واحدًا على الأقل');
  }

  return rawItems.map((item) => {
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

    const rawPrice =
      item.cost !== undefined && item.cost !== null && item.cost !== ''
        ? item.cost
        : item.price !== undefined && item.price !== null && item.price !== ''
        ? item.price
        : meta.cost;

    const price = Number(rawPrice);
    if (!Number.isFinite(price) || price < 0) {
      throw badRequest('invalid_item', 'تكلفة البند غير صالحة');
    }

    return {
      product_id: item.product_id || null,
      product_name: item.product_name || null,
      unit_id: item.unit_id || null,
      unit_name: item.unit_name || meta.unit_name || null,
      quantity,
      price,
      discount: Number(item.discount ?? 0) || 0,
      cost: price,
      batch_number:
        item.batch_number === undefined || item.batch_number === null
          ? null
          : String(item.batch_number).trim(),
      expiry_date: item.expiry_date || null,
    };
  });
}

// ───────────────────────────────────────────────
//  💰 رصيد المورد من الـ ledger
// ───────────────────────────────────────────────
async function refreshSupplierBalance(client, tenantId, supplierId) {
  await client.query(
    `UPDATE suppliers s
     SET balance = COALESCE(
       (SELECT COALESCE(SUM(credit), 0) - COALESCE(SUM(debit), 0)
        FROM ledger_entries
        WHERE tenant_id = $1 AND account_id = $2 AND account_type = 'supplier'),
       0
     ), updated_at = NOW()
     WHERE id = $2 AND tenant_id = $1`,
    [tenantId, supplierId]
  );

  const res = await client.query(
    `SELECT balance FROM suppliers WHERE id = $1 AND tenant_id = $2`,
    [supplierId, tenantId]
  );
  return Number(res.rows[0]?.balance || 0);
}

// ───────────────────────────────────────────────
//  ↩️ عكس أثر فاتورة الشراء
// ───────────────────────────────────────────────
async function reverseInvoiceEffects(client, user, invoice, items, reason) {
  const tenantId = user.tenant_id;

  // Pharmacy purchase invoices have received batch quantities. Reverse them
  // only if every batch still holds the full received quantity.
  const allocationResult = await client.query(
    `SELECT batch_id, SUM(quantity_base)::numeric AS quantity_base
       FROM inventory_batch_allocations
      WHERE tenant_id = $1
        AND source_type = 'purchase'
        AND source_id = $2
        AND direction = 'receive'
      GROUP BY batch_id`,
    [tenantId, invoice.id]
  );
  const batchAllocations = allocationResult.rows;

  for (const allocation of batchAllocations) {
    const batchResult = await client.query(
      `SELECT id, quantity_base
         FROM product_batches
        WHERE id = $1 AND tenant_id = $2
        FOR UPDATE`,
      [allocation.batch_id, tenantId]
    );
    const available = Number(batchResult.rows[0]?.quantity_base || 0);
    if (
      !batchResult.rows.length ||
      available < Number(allocation.quantity_base || 0)
    ) {
      const err = new Error(
        'لا يمكن إلغاء أو حذف فاتورة الشراء لأن شحنة مرتبطة بها تم استخدامها'
      );
      err.statusCode = 409;
      err.code = 'batch_consumed';
      throw err;
    }
  }

  for (const item of items) {
    if (!item.product_id || !item.unit_id) continue;
    await recordMovement(client, {
      tenantId,
      organizationId: user.organization_id || null,
      productId: item.product_id,
      productName: item.product_name,
      unitId: item.unit_id,
      changeAmount: -Math.abs(Number(item.quantity || 0)),
      entryType: 'adjustment',
      reason,
      referenceId: invoice.id,
      referenceNumber: `${invoice.invoice_number}-REVERSE`,
      unitCost: Number(item.cost || 0),
      createdBy: user.sub,
      createdByName: user.email,
      date: todayLocal(),
      allowNegative: false,
    });
  }

  for (const allocation of batchAllocations) {
    await client.query(
      `UPDATE product_batches
          SET quantity_base = quantity_base - $1, updated_at = NOW()
        WHERE id = $2 AND tenant_id = $3`,
      [allocation.quantity_base, allocation.batch_id, tenantId]
    );
  }

  if (batchAllocations.length > 0) {
    await client.query(
      `DELETE FROM inventory_batch_allocations
        WHERE tenant_id = $1 AND source_type = 'purchase' AND source_id = $2`,
      [tenantId, invoice.id]
    );
  }

  if (invoice.supplier_id) {
    await client.query(
      `DELETE FROM ledger_entries
       WHERE tenant_id = $1 AND reference_id = $2 AND account_id = $3
         AND account_type = 'supplier' AND entry_type IN ('invoice', 'payment')`,
      [tenantId, invoice.id, invoice.supplier_id]
    );
    await refreshSupplierBalance(client, tenantId, invoice.supplier_id);
  }
}

async function safeNotify(payload) {
  try {
    await notifyAdmins(payload);
  } catch (notifErr) {
    console.warn('⚠️ Notification failed (non-fatal):', notifErr.message);
  }
}

// ═══════════════════════════════════════════════
//  GET list / detail
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const { supplier_id, status, start_date, end_date, include, limit = 200 } = req.query;

    let where = 'WHERE 1=1';
    const params = [];

    if (supplier_id) {
      params.push(supplier_id);
      where += ` AND pi.supplier_id = $${params.length}`;
    }
    if (status) {
      params.push(status);
      where += ` AND pi.status = $${params.length}`;
    }
    if (start_date) {
      params.push(start_date);
      where += ` AND pi.date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      where += ` AND pi.date <= $${params.length}`;
    }

    params.push(Math.min(parseInt(limit) || 200, 500));

    const itemsSelect = `, COALESCE((SELECT json_agg(pii ORDER BY pii.created_at)
                       FROM purchase_invoice_items pii WHERE pii.invoice_id = pi.id), '[]'::json) AS purchase_invoice_items`;

    const result = await queryAsUser(
      user,
      `SELECT pi.*${itemsSelect}
       FROM purchase_invoices pi
       ${where}
       ORDER BY pi.created_at DESC
       LIMIT $${params.length}`,
      params
    );

    res.json({ ok: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    console.error('GET /purchase-invoices/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT pi.*,
         COALESCE((SELECT json_agg(pii ORDER BY pii.created_at)
                   FROM purchase_invoice_items pii WHERE pii.invoice_id = pi.id), '[]'::json) AS purchase_invoice_items
       FROM purchase_invoices pi
       WHERE pi.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /purchase-invoices/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST — إنشاء (ذرّي)
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, requirePermission('purchases'), idempotencyMiddleware, async (req, res) => {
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
      invoice_number,
      supplier_id, supplier_name, supplier_phone,
      paid = 0,
      date, notes,
      items: rawItems = [],
    } = req.body;

    if (!invoice_number) {
      return res.status(400).json({ ok: false, error: 'invoice_number_required' });
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

    const unitMeta = await loadUnitMeta(client, tenantId, rawItems);
    const items = prepareItems(rawItems, unitMeta);

    let totals;
    try {
      totals = computeFromBody(items, req.body, paid);
    } catch (calcErr) {
      await client.query('ROLLBACK');
      return res.status(calcErr.statusCode || 400).json({
        ok: false,
        error: calcErr.code || 'invalid_invoice',
        message: calcErr.message,
        ...(calcErr.details && { details: calcErr.details }),
      });
    }

    if (isPharmacy) {
      validatePharmacyPurchaseBatches(totals.items);
    }

    let previousBalance = 0;
    if (supplier_id) {
      const balRes = await client.query(
        `SELECT balance FROM suppliers WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [supplier_id, tenantId]
      );
      previousBalance = Number(balRes.rows[0]?.balance || 0);
    }

    const invoicePercentages = deriveInvoicePercentages(totals);

    const invResult = await client.query(
      `INSERT INTO purchase_invoices
        (invoice_number, supplier_id, supplier_name, supplier_phone,
         previous_balance, subtotal, discount, tax, total, paid, remaining,
         discount_percent, tax_percent,
         date, notes, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [
        invoice_number,
        supplier_id || null,
        supplier_name || null,
        supplier_phone || null,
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
      ]
    );
    const invoice = invResult.rows[0];

    // البنود: نحتاج معرّف البند عند تسجيل استلام الشحنة.
    if (isPharmacy) {
      for (const item of totals.items) {
        const itemResult = await client.query(
          `INSERT INTO purchase_invoice_items
            (invoice_id, product_id, product_name, quantity, cost, discount, total,
             unit_id, unit_name, tenant_id, organization_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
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
          ]
        );
        item.item_id = itemResult.rows[0].id;
      }
    } else {
      // Store behavior remains one bulk insert.
      const values = [];
      const placeholders = totals.items.map((item, i) => {
        const base = i * 11;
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
          user.organization_id || null
        );
        return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11})`;
      });

      await client.query(
        `INSERT INTO purchase_invoice_items
          (invoice_id, product_id, product_name, quantity, cost, discount, total,
           unit_id, unit_name, tenant_id, organization_id)
         VALUES ${placeholders.join(',')}`,
        values
      );
    }

    // المخزون + تحديث آخر تكلفة
    for (const item of totals.items) {
      if (!item.product_id || !item.unit_id) continue;

      let batchId = null;

      if (isPharmacy) {
        const existingBatch = await client.query(
          `SELECT id, expiry_date::text AS expiry_date
             FROM product_batches
            WHERE tenant_id = $1
              AND product_id = $2
              AND batch_number = $3
            FOR UPDATE`,
          [tenantId, item.product_id, item.batch_number]
        );

        if (existingBatch.rows.length > 0) {
          const storedExpiry = String(existingBatch.rows[0].expiry_date).slice(0, 10);
          if (storedExpiry !== item.expiry_date) {
            const err = new Error(
              'تاريخ الانتهاء لا يطابق شحنة مسجلة بنفس رقم التشغيلة'
            );
            err.statusCode = 409;
            err.code = 'batch_expiry_mismatch';
            throw err;
          }
          batchId = existingBatch.rows[0].id;
        } else {
          const createdBatch = await client.query(
            `INSERT INTO product_batches
              (tenant_id, organization_id, product_id, batch_number, expiry_date, quantity_base, created_by)
             VALUES ($1, $2, $3, $4, $5, 0, $6)
             RETURNING id`,
            [
              tenantId,
              user.organization_id || null,
              item.product_id,
              item.batch_number,
              item.expiry_date,
              user.sub,
            ]
          );
          batchId = createdBatch.rows[0].id;
        }
      }

      const movement = await recordMovement(client, {
        tenantId,
        organizationId: user.organization_id || null,
        productId: item.product_id,
        productName: item.product_name,
        unitId: item.unit_id,
        changeAmount: Number(item.quantity || 0),
        entryType: 'purchase',
        reason: 'فاتورة مشتريات',
        referenceId: invoice.id,
        referenceNumber: invoice_number,
        unitCost: item.cost,
        createdBy: user.sub,
        createdByName: user.email,
        date: pickDate(date),
        batchId,
        notificationLink: isPharmacy ? '/pharmacy/purchases' : '/store/inventory',
      });

      if (isPharmacy) {
        const baseQuantity = Number(movement.baseQuantity) || 0;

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
           VALUES ($1, $2, $3, $4, 'purchase', $5, $6, 'receive', $7, $8)`,
          [
            tenantId,
            user.organization_id || null,
            item.product_id,
            batchId,
            invoice.id,
            item.item_id,
            baseQuantity,
            user.sub,
          ]
        );

        item.base_quantity = baseQuantity;
      }

      if (item.cost > 0) {
        await client.query(
          `UPDATE product_units
           SET cost = $1, updated_at = NOW()
           WHERE product_id = $2 AND unit_id = $3 AND tenant_id = $4`,
          [item.cost, item.product_id, item.unit_id, tenantId]
        );
      }
    }

    if (supplier_id && totals.total > 0) {
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1,$2,$3,'supplier','invoice',$4,$5,0,$6,$7,$8,$9)`,
        [
          tenantId, user.organization_id || null,
          supplier_id, invoice.id, invoice_number,
          totals.total, `فاتورة مشتريات ${invoice_number}`,
          pickDate(date), JSON.stringify({ invoice_number }),
        ]
      );
    }

    if (supplier_id && totals.paid > 0) {
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1,$2,$3,'supplier','payment',$4,$5,$6,0,$7,$8,$9)`,
        [
          tenantId, user.organization_id || null,
          supplier_id, invoice.id, invoice_number,
          totals.paid, `دفعة فاتورة ${invoice_number}`,
          pickDate(date),
          JSON.stringify({ payment_type: 'invoice_payment', invoice_number }),
        ]
      );
    }

    let supplierBalanceAfter = null;
    if (supplier_id && (totals.total > 0 || totals.paid > 0)) {
      supplierBalanceAfter = await refreshSupplierBalance(client, tenantId, supplier_id);
    }

    // 🏦 الخزينة: صرف الجزء المدفوع فقط
    if (Number(totals.paid) > 0) {
      await postTreasuryEntry(client, {
        tenantId,
        userId: user.sub,
        type: 'payment',
        amount: totals.paid,
        method: ['cash', 'card', 'transfer', 'cheque'].includes(req.body.payment_method)
          ? req.body.payment_method
          : 'cash',
        partyType: 'supplier',
        partyId: supplier_id || null,
        reference: invoice_number,
        description: `دفعة فاتورة شراء ${invoice_number}`,
        txnDate: pickDate(date),
        sourceType: 'purchase_invoice',
        sourceId: invoice.id,
        sourceKey: 'payment',
      });
    }

    await client.query('COMMIT');

    await req.audit({
      action: 'create',
      tableName: 'purchase_invoices',
      recordId: invoice.id,
      newData: invoice,
    });

    await safeNotify({
      tenantId,
      organizationId: user.organization_id || null,
      title: '📦 فاتورة شراء جديدة',
      message: `${invoice_number} — ${Number(totals.total).toFixed(2)} ج.م${supplier_name ? ` — من ${supplier_name}` : ''}`,
      type: 'info',
      link: isPharmacy ? '/pharmacy/purchases' : '/store/purchase',
    });

    res.status(201).json({
      ok: true,
      data: {
        ...invoice,
        purchase_invoice_items: totals.items.map((item) => ({
          product_id: item.product_id,
          product_name: item.product_name,
          unit_id: item.unit_id,
          unit_name: item.unit_name,
          quantity: item.quantity,
          cost: money(item.price),
          discount: money(item.discount || 0),
          total: money(item.line_total),
          batch_number: item.batch_number || null,
          expiry_date: item.expiry_date || null,
          base_quantity: item.base_quantity ?? null,
        })),
        supplier_balance_after: supplierBalanceAfter,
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
    console.error('POST /purchase-invoices/rls error:', err.message);

    if (sendDbError(res, err)) return;

    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'invoice_number_exists' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return res.status(err.statusCode).json({
        ok: false,
        error: err.code,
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
//  PUT — paid / status / notes
// ═══════════════════════════════════════════════
router.put('/rls/:id', optionalAuth, requirePermission('purchases'), async (req, res) => {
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

    const curRes = await client.query(
      `SELECT * FROM purchase_invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }
    const current = curRes.rows[0];
    let balanceAfter = null;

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

      if (current.supplier_id && delta !== 0) {
        // للمورد: الدفع يزيد المدين (debit) ويخفّض الالتزام
        const debit = delta > 0 ? Math.abs(delta) : 0;
        const credit = delta < 0 ? Math.abs(delta) : 0;
        await client.query(
          `INSERT INTO ledger_entries
            (tenant_id, organization_id, account_id, account_type,
             entry_type, reference_id, reference_number,
             debit, credit, description, entry_date, metadata)
           VALUES ($1,$2,$3,'supplier','payment',$4,$5,$6,$7,$8,$9,$10)`,
          [
            tenantId,
            user.organization_id || null,
            current.supplier_id,
            current.id,
            current.invoice_number,
            debit,
            credit,
            delta > 0
              ? `دفعة إضافية ${current.invoice_number}`
              : `تسوية دفعة ${current.invoice_number}`,
            todayLocal(),
            JSON.stringify({ payment_type: 'invoice_payment_adjustment', delta }),
          ]
        );
        balanceAfter = await refreshSupplierBalance(client, tenantId, current.supplier_id);
      }

      // 🏦 تسوية الخزينة مع المبلغ المدفوع الجديد
      await syncTreasuryToAmount(client, {
        tenantId,
        userId: user.sub,
        sourceType: 'purchase_invoice',
        sourceId: current.id,
        baseType: 'payment',
        targetAmount: newPaid,
        partyType: 'supplier',
        partyId: current.supplier_id || null,
        reference: current.invoice_number,
        description: `تسوية دفعة الشراء ${current.invoice_number}`,
      });
    }

    if (updates.status !== undefined) {
      const next = updates.status;
      if (next === 'cancelled' && current.status !== 'cancelled') {
        const itemsRes = await client.query(
          `SELECT * FROM purchase_invoice_items WHERE invoice_id = $1`,
          [current.id]
        );
        await reverseInvoiceEffects(
          client, user, current, itemsRes.rows,
          `إلغاء الفاتورة ${current.invoice_number}`
        );
        await reverseTreasuryForSource(client, {
          tenantId,
          userId: user.sub,
          sourceType: 'purchase_invoice',
          sourceId: current.id,
          reason: `عكس خزينة إلغاء الفاتورة ${current.invoice_number}`,
        });
        balanceAfter = current.supplier_id
          ? await refreshSupplierBalance(client, tenantId, current.supplier_id)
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
      .map((k, i) => `${k} = $${i + 1}`)
      .join(', ');
    const values = Object.values(updates);
    values.push(req.params.id);

    const result = await client.query(
      `UPDATE purchase_invoices
       SET ${setClause}, updated_at = NOW()
       WHERE id = $${values.length}
       RETURNING *`,
      values
    );

    await client.query('COMMIT');

    await req.audit({
      action: 'update',
      tableName: 'purchase_invoices',
      recordId: req.params.id,
      oldData: current,
      newData: result.rows[0],
    });

    await safeNotify({
      tenantId,
      organizationId: user.organization_id || null,
      title: '📝 تحديث فاتورة مشتريات',
      message: `${result.rows[0].invoice_number} — ${result.rows[0].status || 'updated'}`,
      type: 'info',
      link: isPharmacy ? '/pharmacy/purchases' : '/store/purchase',
    });

    res.json({
      ok: true,
      data: { ...result.rows[0], supplier_balance_after: balanceAfter },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /purchase-invoices/rls/:id error:', err.message);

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
//  POST /api/purchase-invoices/rls/:id/payments
//  دفعة لمورد على فاتورة قائمة — قيد + رصيد
// ═══════════════════════════════════════════════
router.post('/rls/:id/payments', optionalAuth, requirePermission('purchases'), async (req, res) => {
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

    const curRes = await client.query(
      `SELECT * FROM purchase_invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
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

    if (current.supplier_id) {
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1,$2,$3,'supplier','payment',$4,$5,$6,0,$7,$8,$9)`,
        [
          tenantId,
          user.organization_id || null,
          current.supplier_id,
          current.id,
          current.invoice_number,
          amount,
          `دفعة للفاتورة ${current.invoice_number}`,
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
      `UPDATE purchase_invoices
       SET paid = $1, remaining = $2, updated_at = NOW()
       WHERE id = $3 AND tenant_id = $4
       RETURNING *`,
      [newPaid, newRemaining, current.id, tenantId]
    );

    const balanceAfter = current.supplier_id
      ? await refreshSupplierBalance(client, tenantId, current.supplier_id)
      : null;

    await client.query('COMMIT');

    await req.audit({
      action: 'payment',
      tableName: 'purchase_invoices',
      recordId: current.id,
      newData: { amount, paid: newPaid, remaining: newRemaining },
    });

    res.json({
      ok: true,
      data: {
        ...upd.rows[0],
        amount,
        supplier_balance_after: balanceAfter,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /purchase-invoices/rls/:id/payments error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════
//  DELETE — عكس ثم حذف
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, requirePermission('purchases'), async (req, res) => {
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

    const curRes = await client.query(
      `SELECT * FROM purchase_invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [req.params.id, tenantId]
    );
    if (curRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'invoice_not_found' });
    }
    const current = curRes.rows[0];

    const itemsRes = await client.query(
      `SELECT * FROM purchase_invoice_items WHERE invoice_id = $1`,
      [current.id]
    );

    if (current.status !== 'cancelled') {
      await reverseInvoiceEffects(
        client, user, current, itemsRes.rows,
        `حذف الفاتورة ${current.invoice_number}`
      );
    } else if (current.supplier_id) {
      await client.query(
        `DELETE FROM ledger_entries
         WHERE tenant_id = $1 AND reference_id = $2 AND account_type = 'supplier'`,
        [tenantId, current.id]
      );
      await refreshSupplierBalance(client, tenantId, current.supplier_id);
    }

    await reverseTreasuryForSource(client, {
      tenantId,
      userId: user.sub,
      sourceType: 'purchase_invoice',
      sourceId: current.id,
      reason: `عكس خزينة حذف الفاتورة ${current.invoice_number}`,
    });

    await client.query(`DELETE FROM purchase_invoice_items WHERE invoice_id = $1`, [current.id]);
    await client.query(`DELETE FROM purchase_invoices WHERE id = $1 AND tenant_id = $2`, [current.id, tenantId]);

    await client.query('COMMIT');

    await req.audit({
      action: 'delete',
      tableName: 'purchase_invoices',
      recordId: current.id,
      oldData: current,
    });

    res.json({ ok: true, deleted: current });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('DELETE /purchase-invoices/rls/:id error:', err.message);
    if (sendDbError(res, err)) return;
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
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

module.exports = router;
