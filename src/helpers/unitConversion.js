// ═══════════════════════════════════════════════════════════
//  src/helpers/unitConversion.js
//  أدوات التحويل بين الوحدات (وحدة أساس + معامل)
// ═══════════════════════════════════════════════════════════

/**
 * معامل التحويل لوحدة منتج معيّن.
 * المصدر الوحيد: product_units.conversion_factor (ثم 1 احتياطًا)
 */
async function factorOf(client, productId, unitId) {
  const res = await client.query(
    `SELECT COALESCE(pu.conversion_factor, 1) AS factor
 FROM product_units pu
 WHERE pu.product_id = $1 AND pu.unit_id = $2
 LIMIT 1`,
    [productId, unitId]
  );

  const factor = Number(res.rows[0]?.factor);
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

/** معرّف وحدة الأساس للمنتج (أو null) */
async function baseUnitIdOf(client, tenantId, productId) {
  const res = await client.query(
    `SELECT unit_id FROM product_units
 WHERE tenant_id = $1 AND product_id = $2 AND is_base = true
 LIMIT 1`,
    [tenantId, productId]
  );
  return res.rows[0]?.unit_id || null;
}

/** الكمية المتاحة بوحدة معيّنة (تُحسب من رصيد وحدة الأساس) */
async function availableOf(client, productId, unitId, tenantId) {
  const baseUnitId = await baseUnitIdOf(client, tenantId, productId);

  if (!baseUnitId) {
    const own = await client.query(
      `SELECT quantity FROM product_units
 WHERE product_id = $1 AND unit_id = $2 LIMIT 1`,
      [productId, unitId]
    );
    return Math.floor(Number(own.rows[0]?.quantity) || 0);
  }

  const factor = await factorOf(client, productId, unitId);

  const base = await client.query(
    `SELECT quantity FROM product_units
 WHERE product_id = $1 AND unit_id = $2 LIMIT 1`,
    [productId, baseUnitId]
  );

  const baseQty = Number(base.rows[0]?.quantity) || 0;
  return Math.floor(baseQty / Math.max(factor, 1));
}

module.exports = {
  factorOf,
  baseUnitIdOf,
  availableOf,
};
