// ═══════════════════════════════════════════════════════════
//  src/helpers/unitConversion.js
//  أدوات التحويل بين الوحدات (وحدة أساس + معامل)
// ═══════════════════════════════════════════════════════════

/**
 * معامل التحويل لوحدة منتج معيّن.
 * الأولوية: product_units.conversion_factor ثم units.conversion_factor ثم 1
 */
async function factorOf(client, productId, unitId) {
  const res = await client.query(
    `SELECT COALESCE(pu.conversion_factor, u.conversion_factor, 1) AS factor
       FROM product_units pu
       JOIN units u ON u.id = pu.unit_id
      WHERE pu.product_id = $1 AND pu.unit_id = $2
      LIMIT 1`,
    [productId, unitId]
  );

  const factor = Number(res.rows[0]?.factor);
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

/** معرّف وحدة الأساس للمحل (أو null) */
async function baseUnitIdOf(client, tenantId) {
  const res = await client.query(
    `SELECT id FROM units
      WHERE tenant_id = $1 AND is_base = true
      ORDER BY created_at
      LIMIT 1`,
    [tenantId]
  );
  return res.rows[0]?.id || null;
}

/** الكمية المتاحة بوحدة معيّنة (تُحسب من رصيد وحدة الأساس) */
async function availableOf(client, productId, unitId, tenantId) {
  const baseUnitId = await baseUnitIdOf(client, tenantId);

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
