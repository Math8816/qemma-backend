// ═══════════════════════════════════════════════════════════
//  src/services/inventoryCosting.js
//  Weighted-average inventory costing in the product base unit.
//  - products.weighted_avg_cost is the source of truth.
//  - product_units.cost is derived: weighted_avg_cost * conversion_factor.
//  - Purchase inbound and return/reversal movements re-value the average
//    at the movement's base-unit cost, keeping inventory value and future
//    COGS consistent across all selling units.
// ═══════════════════════════════════════════════════════════

const { round } = require('../utils/money');
const { lockInventoryTenant } = require('./inventoryLock');

function costRound(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : 0;
}

async function getBaseStock(client, tenantId, productId) {
  const result = await client.query(
    `SELECT COALESCE(
       SUM(COALESCE(base_quantity, change_amount)),
       0
     )::numeric AS quantity
       FROM inventory_log
      WHERE tenant_id = $1 AND product_id = $2`,
    [tenantId, productId]
  );
  return Number(result.rows[0]?.quantity) || 0;
}

async function getAverageCost(client, tenantId, productId) {
  const result = await client.query(
    `SELECT COALESCE(weighted_avg_cost, 0)::numeric AS cost
       FROM products
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, productId]
  );
  return Number(result.rows[0]?.cost) || 0;
}

async function syncProductUnitCosts(client, tenantId, productId, baseCost) {
  const safeBaseCost = costRound(Math.max(0, Number(baseCost) || 0));
  await client.query(
    `UPDATE product_units
        SET cost = ROUND($1::numeric * conversion_factor, 6),
            updated_at = NOW()
      WHERE tenant_id = $2 AND product_id = $3`,
    [safeBaseCost, tenantId, productId]
  );
  return safeBaseCost;
}

async function setAverageCost(client, tenantId, productId, newAverage) {
  await lockInventoryTenant(client, tenantId);
  const safeAverage = await syncProductUnitCosts(
    client,
    tenantId,
    productId,
    newAverage
  );
  await client.query(
    `UPDATE products
        SET weighted_avg_cost = $1, updated_at = NOW()
      WHERE tenant_id = $2 AND id = $3`,
    [safeAverage, tenantId, productId]
  );
  return safeAverage;
}

/**
 * Re-value the moving-average cost before a movement is recorded.
 *
 * @param {object} params
 * @param {object} params.client                 PG client inside a transaction
 * @param {string} params.tenantId
 * @param {string} params.productId
 * @param {number} params.baseQuantityDelta      Positive = inbound, negative = outbound
 * @param {number} params.baseUnitCost           Cost per BASE unit for this movement
 * @param {boolean} [params.skipZeroCost=true]   Do not erase an existing average with a missing cost
 * @returns {Promise<number>} the resulting base-unit average cost
 */
async function applyInventoryCostMovement({
  client,
  tenantId,
  productId,
  baseQuantityDelta,
  baseUnitCost,
  skipZeroCost = true,
}) {
  await lockInventoryTenant(client, tenantId);
  const delta = Number(baseQuantityDelta) || 0;
  const movementCost = Math.max(0, Number(baseUnitCost) || 0);
  if (!productId || delta === 0) {
    return getAverageCost(client, tenantId, productId);
  }
  if (skipZeroCost && movementCost <= 0) {
    return getAverageCost(client, tenantId, productId);
  }

  const [currentStock, currentAverage] = await Promise.all([
    getBaseStock(client, tenantId, productId),
    getAverageCost(client, tenantId, productId),
  ]);

  const currentCost = Math.max(0, currentAverage);
  let newAverage = currentCost;

  if (delta > 0) {
    const newStock = currentStock + delta;
    if (newStock <= 0) {
      newAverage = movementCost;
    } else {
      const currentValue = Math.max(0, currentStock) * currentCost;
      newAverage = (currentValue + delta * movementCost) / newStock;
    }
  } else {
    const removed = Math.abs(delta);
    const newStock = currentStock - removed;
    if (newStock > 0) {
      const currentValue = Math.max(0, currentStock) * currentCost;
      const removedValue = removed * movementCost;
      newAverage = Math.max(0, currentValue - removedValue) / newStock;
    }
  }

  return setAverageCost(client, tenantId, productId, newAverage);
}

module.exports = {
  costRound,
  getBaseStock,
  getAverageCost,
  syncProductUnitCosts,
  setAverageCost,
  applyInventoryCostMovement,
  // Re-export for callers that want the same precision as invoice money.
  moneyRound: round,
};
