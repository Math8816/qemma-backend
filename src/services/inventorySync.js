// ═══════════════════════════════════════════════════════════
//  src/services/inventorySync.js
// ═══════════════════════════════════════════════════════════

const { notifyAdmins } = require('./notificationService');
const { computeMovement, getStockAlert } = require('./inventory/movementMath');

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
    createdBy = null,
    createdByName = null,
    date = new Date().toISOString().split('T')[0],
    allowNegative = false,
  } = params;

  // ═══ شبكة أمان: جلب unitName تلقائياً إن لم يُمرر ═══
  let unitName = params.unitName || null;
  if (!unitName && unitId) {
    const uRes = await client.query(
      `SELECT name FROM units WHERE id = $1`,
      [unitId]
    );
    unitName = uRes.rows[0]?.name || null;
  }

  // 1️⃣ احسب الرصيد الحقيقي من inventory_log (المصدر الوحيد)
  const balanceRows = await client.query(
    `SELECT COALESCE(SUM(change_amount), 0)::numeric AS balance
     FROM inventory_log
     WHERE tenant_id = $1
       AND product_id = $2
       AND unit_id = $3`,
    [tenantId, productId, unitId]
  );

  let movement;
  try {
    movement = computeMovement({
      previousQty: Number(balanceRows.rows[0]?.balance) || 0,
      changeAmount,
      entryType,
      allowNegative,
    });
  } catch (err) {
    if (err.code === 'INSUFFICIENT_STOCK') {
      err.message = `الكمية غير كافية للـ "${productName}" — ${err.message}`;
      err.details = {
        ...err.details,
        product_id: productId,
        product_name: productName,
        unit_id: unitId,
      };
    }
    throw err;
  }

  const { previousQty, newQty } = movement;

  // 3️⃣ سجّل الحركة في inventory_log (المصدر الوحيد)
  await client.query(
    `INSERT INTO inventory_log
      (tenant_id, organization_id, product_id, product_name, unit_id, unit_name,
       change_amount, previous_qty, new_qty, entry_type, reason,
       reference_id, reference_number, unit_cost, total_value,
       created_by, created_by_name, date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      tenantId,
      organizationId,
      productId,
      productName,
      unitId,
      unitName,
      Number(changeAmount),
      previousQty,
      newQty,
      entryType,
      reason,
      referenceId,
      referenceNumber,
      Number(unitCost) || 0,
      Number(changeAmount) * (Number(unitCost) || 0),
      createdBy,
      createdByName,
      date,
    ]
  );

  // 4️⃣ Sync stock (cache)
  await client.query(
    `INSERT INTO stock
      (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity)
     VALUES ($1, $2, $3, $4, $5, 0)
     ON CONFLICT (tenant_id, product_id, unit_id)
     DO UPDATE SET
       quantity = EXCLUDED.quantity,
       updated_at = NOW()`,
    [tenantId, organizationId, productId, unitId, newQty]
  );

  // 5️⃣ Sync product_units (cache)
  await client.query(
    `UPDATE product_units
     SET quantity = $1, updated_at = NOW()
     WHERE tenant_id = $2
       AND product_id = $3
       AND unit_id = $4`,
    [newQty, tenantId, productId, unitId]
  );

    // ═══════════════════════════════════════════════════════════
  //  🔔 إشعارات المخزون
  // ═══════════════════════════════════════════════════════════
  try {
    const minQtyRes = await client.query(
      `SELECT min_quantity FROM product_units
       WHERE tenant_id = $1 AND product_id = $2 AND unit_id = $3`,
      [tenantId, productId, unitId]
    );
    const minQuantity = Number(minQtyRes.rows[0]?.min_quantity) || 0;

    const alert = getStockAlert({
      previousQty,
      newQty,
      minQuantity,
      changeAmount,
    });

    if (alert === 'out') {
      await notifyAdmins({
        tenantId,
        organizationId,
        title: '❌ نفد المخزون',
        message: `${productName || 'منتج'} — نفد تماماً`,
        type: 'error',
        link: '/store/inventory',
      });
    } else if (alert === 'low') {
      await notifyAdmins({
        tenantId,
        organizationId,
        title: '⚠️ مخزون منخفض',
        message: `${productName || 'منتج'} — تبقى ${newQty} ${unitName || ''} (الحد الأدنى: ${minQuantity})`,
        type: 'warning',
        link: '/store/inventory',
      });
    }
  } catch (notifErr) {
    console.warn('⚠️ Stock notification failed (non-fatal):', notifErr.message);
  }

  return {
    previousQty,
    newQty,
    changeAmount: Number(changeAmount),
  };
}

module.exports = {
  recordMovement,
};