// ═══════════════════════════════════════════════════════════
//  src/services/inventorySync.js
//  المخزون بوحدة الأساس فقط:
//  - الرصيد المرجعي = SUM(base_quantity) للمنتج (كل الوحدات)
//  - كل حركة تُحوَّل إلى وحدة الأساس قبل التخزين
//  - product_units/stock تُحدَّث بقيم مشتقّة (الرصيد ÷ المعامل)
// ═══════════════════════════════════════════════════════════

const { notifyAdmins } = require('./notificationService');
const { computeMovement, getStockAlert } = require('./inventory/movementMath');
const { factorOf, baseUnitIdOf } = require('../helpers/unitConversion');
const { round } = require('../utils/money');
const { lockInventoryTenant } = require('./inventoryLock');

function noBaseUnit() {
  const err = new Error('لم تُعرَّف وحدة أساس للمحل — عيّنها من شاشة وحدات القياس');
  err.statusCode = 409;
  err.code = 'no_base_unit';
  return err;
}

async function recordMovement(client, params) {
  const {
    tenantId,
    organizationId = null,
    productId,
    productName = null,
    unitId,
    changeAmount,
    entryType,
    reason = null,
    referenceId = null,
    referenceNumber = null,
    unitCost = 0,
    baseUnitCost = null,
    createdBy = null,
    createdByName = null,
    date = new Date().toISOString().split('T')[0],
    allowNegative = false,
    batchId = null,
    notificationLink = '/store/inventory',
  } = params;

  await lockInventoryTenant(client, tenantId);

  // ═══ اسم الوحدة المدخلة ═══
  let unitName = params.unitName || null;
  if (!unitName && unitId) {
    const uRes = await client.query(`SELECT name FROM units WHERE id = $1`, [unitId]);
    unitName = uRes.rows[0]?.name || null;
  }

  // ═══ وحدة الأساس + معامل التحويل ═══
  const baseUnitId = await baseUnitIdOf(client, tenantId, productId);
  if (!baseUnitId) throw noBaseUnit();

  const conversionFactor = await factorOf(client, productId, unitId);
  const baseDelta = round(Number(changeAmount) * conversionFactor);
  const selectedUnitCost = Number(unitCost) || 0;
  const resolvedBaseUnitCost =
    baseUnitCost === null || baseUnitCost === undefined
      ? selectedUnitCost / Math.max(conversionFactor, 0.0001)
      : Number(baseUnitCost) || 0;

  // ═══ الرصيد المرجعي (بوحدة الأساس) ═══
  const balanceRows = await client.query(
    `SELECT COALESCE(SUM(COALESCE(base_quantity, change_amount)), 0)::numeric AS balance
 FROM inventory_log
 WHERE tenant_id = $1 AND product_id = $2`,
    [tenantId, productId]
  );

  let movement;
  try {
    movement = computeMovement({
      previousQty: Number(balanceRows.rows[0]?.balance) || 0,
      changeAmount: baseDelta,
      entryType,
      allowNegative,
    });
  } catch (err) {
    if (err.code === 'insufficient_stock') {
      const first = Array.isArray(err.details) ? err.details[0] || {} : err.details || {};
      err.message =
        `الكمية غير كافية للـ "${productName}" — المتوفر:${first.available}` +
        `(بوحدة الأساس)، المطلوب:${first.requested}`;
      err.details = (Array.isArray(err.details) ? err.details : [first]).map((d) => ({
        ...d,
        product_id: productId,
        product_name: productName,
        unit_id: unitId,
        conversion_factor: conversionFactor,
      }));
    }
    throw err;
  }

  const { previousQty, newQty } = movement;

  // ═══ سجل الحركة: الكمية المدخلة + الكمية بالأساس ═══
  await client.query(
    `INSERT INTO inventory_log
 (tenant_id, organization_id, product_id, product_name, unit_id, unit_name,
 change_amount, previous_qty, new_qty, entry_type, reason,
 reference_id, reference_number, unit_cost, base_unit_cost, total_value,
 created_by, created_by_name, date, base_quantity, conversion_factor, batch_id)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
    [
      tenantId,
      organizationId,
      productId,
      productName,
      unitId,
      unitName,
      baseDelta, // change_amount = الكمية بوحدة الأساس (المصدر الوحيد للرصيد)
      previousQty,
      newQty,
      entryType,
      reason,
      referenceId,
      referenceNumber,
      selectedUnitCost,
      resolvedBaseUnitCost,
      Number(baseDelta) * resolvedBaseUnitCost,
      createdBy,
      createdByName,
      date,
      baseDelta,
      conversionFactor,
      batchId,
    ]
  );

  // ═══ تحديث كل وحدات المنتج بقيم مشتقّة من رصيد الأساس ═══
  const unitRows = await client.query(
    `SELECT pu.unit_id,
 GREATEST(COALESCE(pu.conversion_factor, 1), 0.0001) AS factor
 FROM product_units pu
 JOIN units u ON u.id = pu.unit_id
 WHERE pu.tenant_id = $1 AND pu.product_id = $2`,
    [tenantId, productId]
  );

  for (const row of unitRows.rows) {
    const qty = round(newQty / Number(row.factor));

    await client.query(
      `UPDATE product_units
 SET quantity = $1, updated_at = NOW()
 WHERE tenant_id = $2 AND product_id = $3 AND unit_id = $4`,
      [qty, tenantId, productId, row.unit_id]
    );

    await client.query(
      `UPDATE stock
 SET quantity = $1, updated_at = NOW()
 WHERE tenant_id = $2 AND product_id = $3 AND unit_id = $4`,
      [qty, tenantId, productId, row.unit_id]
    );
  }

  // ═══ ضمان وجود صفّي الأساس ═══
  await client.query(
    `INSERT INTO product_units
 (id, tenant_id, organization_id, product_id, unit_id, quantity, min_quantity,
  cost, conversion_factor, is_base)
 SELECT gen_random_uuid(), $1, $2, $3, $4, $5, 0,
        COALESCE((SELECT weighted_avg_cost FROM products WHERE id = $3 AND tenant_id = $1), 0),
        1, true
 WHERE NOT EXISTS (
 SELECT 1 FROM product_units
 WHERE tenant_id = $1 AND product_id = $3 AND unit_id = $4
 )`,
    [tenantId, organizationId, productId, baseUnitId, newQty]
  );

  await client.query(
    `INSERT INTO stock
 (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity)
 VALUES ($1, $2, $3, $4, $5, 0)
 ON CONFLICT (tenant_id, product_id, unit_id)
 DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = NOW()`,
    [tenantId, organizationId, productId, baseUnitId, newQty]
  );

  // ═══════════════════════════════════════════════════════════
  // إشعارات المخزون (بالوحدة الأساسية)
  // ═══════════════════════════════════════════════════════════
  try {
    await client.query('SAVEPOINT stock_alert');
    const minQtyRes = await client.query(
      `SELECT min_quantity FROM product_units
 WHERE tenant_id = $1 AND product_id = $2 AND unit_id = $3`,
      [tenantId, productId, baseUnitId]
    );
    const minQuantity = Number(minQtyRes.rows[0]?.min_quantity) || 0;

    const alert = getStockAlert({
      previousQty,
      newQty,
      minQuantity,
      changeAmount: baseDelta,
    });

    if (alert === 'out') {
      await notifyAdmins({
        tenantId,
        organizationId,
        title: 'نفد المخزون',
        message: `${productName || 'منتج'}— نفد تماماً`,
        type: 'error',
        link: notificationLink,
      });
    } else if (alert === 'low') {
      await notifyAdmins({
        tenantId,
        organizationId,
        title: 'مخزون منخفض',
        message: `${productName || 'منتج'}— تبقى${newQty}(بوحدة الأساس، الحد الأدنى:${minQuantity})`,
        type: 'warning',
        link: notificationLink,
      });
    }

    await client.query('RELEASE SAVEPOINT stock_alert');
  } catch (notifErr) {
    await client.query('ROLLBACK TO SAVEPOINT stock_alert').catch(() => {});
    console.warn('Stock notification failed (non-fatal):', notifErr.message);
  }

  return {
    previousQty,
    newQty,
    changeAmount: Number(changeAmount),
    baseQuantity: baseDelta,
    conversionFactor,
    baseUnitId,
    batchId,
  };
}

module.exports = {
  recordMovement,
};
