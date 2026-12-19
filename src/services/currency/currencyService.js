// Tenant / organization country + currency resolution and admin updates.

const servicePool = require('../../db-service');
const { CURRENCIES } = require('../settings/registry');
const { getPlatformSettings } = require('../platformSettings');
const {
  COUNTRIES,
  normalizeCountry,
  countryByCurrency,
  getCountryMeta,
} = require('./countries');

const BUSINESS_TABLES = [
  'products',
  'customers',
  'suppliers',
  'sales_invoices',
  'purchase_invoices',
  'returns',
  'operating_expense_entries',
  'ledger_entries',
];

function platformMeta(currencyCode) {
  const code = String(currencyCode || 'EGP').toUpperCase();
  const meta = CURRENCIES[code] || CURRENCIES.EGP;
  return {
    country: countryByCurrency(meta.code),
    currency: meta.code,
    currencySymbolAr: meta.ar,
    currencySymbolEn: meta.en,
    decimals: meta.decimals,
    source: 'platform',
  };
}

async function resolvePlatformCurrency() {
  const platform = await getPlatformSettings();
  return platformMeta(platform?.currency);
}

function metaFromRows(rows) {
  const map = {};
  for (const row of rows) map[row.key] = row.value;

  const country = normalizeCountry(map.country) || countryByCurrency(map.currency);
  if (!country) return null;

  const meta = COUNTRIES[country];
  return {
    ...meta,
    source: 'stored',
  };
}

async function readSettingsRows(db, whereSql, id) {
  const { rows } = await db.query(
    `SELECT key, value FROM settings
      WHERE ${whereSql} AND key IN ('country', 'currency')
      ORDER BY key`,
    [id]
  );
  return rows;
}

async function resolveOrganizationCurrency(orgId, db = servicePool) {
  if (!orgId) return resolvePlatformCurrency();

  const rows = await readSettingsRows(db, 'organization_id = $1', orgId);
  const stored = metaFromRows(rows);
  if (stored) return { ...stored, source: 'organization' };

  return resolvePlatformCurrency();
}

async function resolveTenantCurrency(tenantId, db = servicePool) {
  if (!tenantId) return resolvePlatformCurrency();

  const tenantRows = await readSettingsRows(db, 'tenant_id = $1', tenantId);
  const stored = metaFromRows(tenantRows);
  if (stored) return { ...stored, source: 'tenant' };

  const orgRes = await db.query(
    `SELECT organization_id FROM tenants WHERE id = $1 LIMIT 1`,
    [tenantId]
  );
  const orgId = orgRes.rows[0]?.organization_id;
  if (orgId) {
    const orgStored = await resolveOrganizationCurrency(orgId, db);
    if (orgStored.source !== 'platform') return orgStored;
  }

  return resolvePlatformCurrency();
}

function validateCountryOrThrow(country) {
  const code = normalizeCountry(country);
  if (!code) {
    const err = new Error('الدولة غير صالحة');
    err.statusCode = 400;
    err.code = 'invalid_country';
    throw err;
  }
  return getCountryMeta(code);
}

async function upsertTenantSetting(client, tenantId, key, value) {
  await client.query(
    `INSERT INTO settings (tenant_id, key, value, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (tenant_id, key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [tenantId, key, String(value)]
  );
}

async function upsertOrganizationSetting(client, organizationId, key, value) {
  const updated = await client.query(
    `UPDATE settings
        SET value = $3, updated_at = NOW()
      WHERE organization_id = $1 AND key = $2`,
    [organizationId, key, String(value)]
  );

  if (updated.rowCount === 0) {
    await client.query(
      `INSERT INTO settings (organization_id, key, value, updated_at)
       VALUES ($1, $2, $3, NOW())`,
      [organizationId, key, String(value)]
    );
  }
}

async function setTenantCountry(client, tenantId, country, { setTax = true } = {}) {
  const meta = validateCountryOrThrow(country);

  await upsertTenantSetting(client, tenantId, 'country', meta.code);
  await upsertTenantSetting(client, tenantId, 'currency', meta.currency);
  await upsertTenantSetting(client, tenantId, 'currency_symbol', meta.currencySymbolAr);

  if (setTax) {
    await upsertTenantSetting(client, tenantId, 'tax_rate', meta.taxRate);
  }

  return meta;
}

async function setOrganizationCountry(
  client,
  organizationId,
  country,
  { propagate = true, setTax = true } = {}
) {
  const meta = validateCountryOrThrow(country);

  await upsertOrganizationSetting(client, organizationId, 'country', meta.code);
  await upsertOrganizationSetting(client, organizationId, 'currency', meta.currency);
  await upsertOrganizationSetting(
    client,
    organizationId,
    'currency_symbol',
    meta.currencySymbolAr
  );

  if (propagate) {
    const { rows } = await client.query(
      `SELECT id FROM tenants WHERE organization_id = $1`,
      [organizationId]
    );
    for (const tenant of rows) {
      await setTenantCountry(client, tenant.id, meta.code, { setTax });
    }
  }

  return meta;
}

async function tenantHasBusinessData(db, tenantId) {
  const checks = BUSINESS_TABLES.map(
    (table) => `EXISTS (SELECT 1 FROM ${table} WHERE tenant_id = $1)`
  ).join(' OR ');

  const { rows } = await db.query(
    `SELECT (${checks}) AS has_data`,
    [tenantId]
  );
  return Boolean(rows[0]?.has_data);
}

async function organizationHasBusinessData(db, organizationId) {
  const checks = BUSINESS_TABLES.map(
    (table) => `EXISTS (SELECT 1 FROM ${table} b WHERE b.tenant_id = t.id)`
  ).join(' OR ');

  const { rows } = await db.query(
    `SELECT EXISTS (
       SELECT 1
         FROM tenants t
        WHERE t.organization_id = $1
          AND (${checks})
     ) AS has_data`,
    [organizationId]
  );
  return Boolean(rows[0]?.has_data);
}

module.exports = {
  resolvePlatformCurrency,
  resolveOrganizationCurrency,
  resolveTenantCurrency,
  setTenantCountry,
  setOrganizationCountry,
  tenantHasBusinessData,
  organizationHasBusinessData,
  validateCountryOrThrow,
};
