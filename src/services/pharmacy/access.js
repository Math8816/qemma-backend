// src/services/pharmacy/access.js
// Effective pharmacy access (Pharmacy Lite foundation).
// Chain branches inherit the organization flag; independent tenants use their own flag.

const servicePool = require('../../db-service');

// Pharmacy uses the existing store roles; no admin/owner role may enter the
// pharmacy portal, and there is no developer override.
const PHARMACY_ROLES = [
  'store_admin',
  'store_manager',
  'employee',
  'accountant',
  'inventory_manager',
  'trial_store_admin',
];

const denied = (reason, extra = {}) => ({
  allowed: false,
  scope: 'none',
  tenantId: null,
  organizationId: null,
  pharmacyEnabled: false,
  source: null,
  reason,
  ...extra,
});

async function resolvePharmacyAccess(user) {
  if (!user?.sub) {
    return denied('authentication_required');
  }

  if (!PHARMACY_ROLES.includes(user.role)) {
    return denied('role_not_allowed');
  }

  if (!user.tenant_id) {
    return denied('tenant_required');
  }

  const { rows } = await servicePool.query(
    `SELECT
       t.id AS tenant_id,
       t.organization_id,
       t.pharmacy_enabled AS tenant_pharmacy_enabled,
       o.id AS organization_exists,
       o.pharmacy_enabled AS organization_pharmacy_enabled
     FROM tenants t
     LEFT JOIN organizations o ON o.id = t.organization_id
     WHERE t.id = $1
     LIMIT 1`,
    [user.tenant_id]
  );

  if (!rows.length) {
    return denied('tenant_not_found', { tenantId: user.tenant_id });
  }

  const row = rows[0];
  const hasOrganization = Boolean(row.organization_id);

  if (hasOrganization) {
    const enabled = row.organization_pharmacy_enabled === true;
    return {
      allowed: enabled,
      scope: 'organization',
      tenantId: row.tenant_id,
      organizationId: row.organization_id,
      pharmacyEnabled: enabled,
      source: 'organization',
      reason: enabled
        ? 'organization_pharmacy_enabled'
        : 'organization_pharmacy_disabled',
    };
  }

  const enabled = row.tenant_pharmacy_enabled === true;
  return {
    allowed: enabled,
    scope: 'tenant',
    tenantId: row.tenant_id,
    organizationId: null,
    pharmacyEnabled: enabled,
    source: 'tenant',
    reason: enabled
      ? 'tenant_pharmacy_enabled'
      : 'tenant_pharmacy_disabled',
  };
}

module.exports = { resolvePharmacyAccess, PHARMACY_ROLES };
