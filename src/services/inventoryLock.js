// ═══════════════════════════════════════════════════════════
//  src/services/inventoryLock.js
//  Serialize stock/cost mutations per tenant for the lifetime of the
//  current database transaction. This prevents concurrent sales from
//  overselling and concurrent purchases from losing weighted-average
//  cost updates.
// ═══════════════════════════════════════════════════════════

async function lockInventoryTenant(client, tenantId) {
  if (!tenantId) return;
  await client.query(
    `SELECT pg_advisory_xact_lock(
       hashtext('inventory'),
       hashtext($1::text)
     )`,
    [tenantId]
  );
}

module.exports = { lockInventoryTenant };
