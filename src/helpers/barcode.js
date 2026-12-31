// ═══════════════════════════════════════════════════════════
//  src/helpers/barcode.js
//  EAN-13 internal barcode generation (GS1 prefix 2).
// ═══════════════════════════════════════════════════════════

const crypto = require('crypto');

function generateEan13() {
  const base = `2${Array.from({ length: 11 }, () => crypto.randomInt(10)).join('')}`;
  const sum = base
    .split('')
    .reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  const check = (10 - (sum % 10)) % 10;
  return `${base}${check}`;
}

async function generateUniqueBarcode(client, tenantId, attempts = 5) {
  for (let i = 0; i < attempts; i += 1) {
    const code = generateEan13();
    const result = await client.query(
      `SELECT 1 FROM product_units
 WHERE tenant_id = $1 AND barcode = $2
 LIMIT 1`,
      [tenantId, code]
    );
    if (result.rows.length === 0) return code;
  }
  return generateEan13();
}

module.exports = { generateEan13, generateUniqueBarcode };
