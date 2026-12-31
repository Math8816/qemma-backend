// ═══════════════════════════════════════════════════════════════
//  src/services/settings/settingsService.js
//  قراءة مجمّعة + كتابة ذرّية للإعدادات (platform/tenant/organization)
//
//  - platform     → admin_settings        (developer فقط)
//  - tenant       → tenants + settings    (حسب الحقل والدور)
//  - organization → organizations.name    (developer فقط)
//
//  العقود:
//    getSettings(scope, { tenantId, organizationId })  → { settings }
//    updateSettings(scope, patch, { tenantId, organizationId, user, audit }) → { settings }
// ═══════════════════════════════════════════════════════════════

const pool = require('../../db');

let servicePool;
try {
  servicePool = require('../../db-service');
} catch {
  servicePool = pool;
}

const {
  PLATFORM,
  TENANT_IDENTITY,
  TENANT_PREFS,
  ORGANIZATION,
  ORG_PREFS,
} = require('./registry');
const { getPlatformSettings, invalidatePlatformSettingsCache } = require('../platformSettings');
const { countryByCurrency } = require('../currency/countries');

// ─── كشف نوع عمود value (text أو jsonb) مرة واحدة ───
let valueCastPromise = null;

function detectValueCast() {
  if (!valueCastPromise) {
    valueCastPromise = pool
      .query(
        `SELECT data_type
 FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'settings' AND column_name = 'value'
 LIMIT 1`
      )
      .then(({ rows }) => {
        const t = rows[0]?.data_type || 'text';
        return t === 'jsonb' || t === 'json' ? '::jsonb' : '';
      })
      .catch(() => '');
  }
  return valueCastPromise;
}

function httpError(code, message, statusCode = 400, details) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  if (details) err.details = details;
  return err;
}

function defaultsOf(map) {
  const out = {};
  Object.entries(map).forEach(([k, def]) => {
    out[k] = def.default;
  });
  return out;
}

function parseValue(def, raw) {
  if (raw === null || raw === undefined) return def.default;

  if (def.type === 'boolean') {
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return def.default;
  }
  if (def.type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : def.default;
  }
  if (def.type === 'object') {
    try {
      return JSON.parse(raw);
    } catch {
      return def.default;
    }
  }
  return String(raw);
}

function serializeValue(def, value) {
  if (def.type === 'boolean') return value ? 'true' : 'false';
  if (def.type === 'number') return String(value);
  if (def.type === 'object') return JSON.stringify(value);
  return value === null || value === undefined ? '' : String(value);
}

// ═══════════════════════════════════════════════════════════════
//  التحقق من الحقول
// ═══════════════════════════════════════════════════════════════
function validatePatch(scope, patch) {
  const map =
    scope === 'platform'
      ? PLATFORM
      : scope === 'organization'
        ? { ...ORGANIZATION, ...ORG_PREFS }
        : { ...TENANT_IDENTITY, ...TENANT_PREFS };

  const normalized = {};

  for (const [key, raw] of Object.entries(patch)) {
    const def = map[key];

    if (!def) {
      throw httpError('unknown_setting', `مفتاح غير معروف:${key}`, 400, { key });
    }

    let value = raw;

    if (def.type === 'number') {
      value = Number(raw);
      if (!Number.isFinite(value)) {
        throw httpError(def.error, `قيمة غير صالحة لـ${key}`, 400, { key });
      }
    }

    if (def.type === 'boolean') {
      if (raw === 'true' || raw === 'false') value = raw === 'true';
      if (typeof value !== 'boolean') {
        throw httpError(def.error, `قيمة غير صالحة لـ${key}`, 400, { key });
      }
    }

    if (def.type === 'string') {
      if (raw === null || raw === undefined) value = '';
      else if (typeof raw !== 'string') value = String(raw);

      if (typeof value === 'string') value = value.trim();
    }

    if (def.type === 'object' && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
      throw httpError(def.error, `قيمة غير صالحة لـ${key}`, 400, { key });
    }

    if (def.check && !def.check(value)) {
      throw httpError(def.error, `قيمة غير صالحة لـ${key}`, 400, { key });
    }

    normalized[key] = value;
  }

  if (Object.keys(normalized).length === 0) {
    throw httpError('empty_patch', 'لا توجد حقول للتحديث', 400);
  }

  return normalized;
}

// ═══════════════════════════════════════════════════════════════
//  القراءة
// ═══════════════════════════════════════════════════════════════
async function readTenantSettings(tenantId, { privileged = false } = {}) {
  if (!tenantId) throw httpError('tenant_id_required', 'tenant_id مطلوب', 400);

  const db = privileged ? servicePool : pool;

  const tenantRes = await db.query(
    `SELECT id, name, phone, address, email, logo
 FROM tenants WHERE id = $1`,
    [tenantId]
  );

  if (tenantRes.rows.length === 0) {
    throw httpError('tenant_not_found', 'المحل غير موجود', 404);
  }

  const tenant = tenantRes.rows[0];
  const settings = { ...defaultsOf(TENANT_PREFS) };

  const rowsRes = await db.query(
    `SELECT key, value FROM settings WHERE tenant_id = $1`,
    [tenantId]
  );

  for (const row of rowsRes.rows) {
    const def = TENANT_PREFS[row.key];
    if (def) settings[row.key] = parseValue(def, row.value);
  }

  if (!settings.country && settings.currency) {
    const derivedCountry = countryByCurrency(settings.currency);
    if (derivedCountry) settings.country = derivedCountry;
  }

  Object.keys(TENANT_IDENTITY).forEach((k) => {
    if (tenant[k] !== null && tenant[k] !== undefined) settings[k] = tenant[k];
  });

  return { settings };
}

async function readOrgSettings(organizationId) {
  if (!organizationId) {
    throw httpError('organization_id_required', 'organization_id مطلوب', 400);
  }

  const { rows } = await pool.query(
    `SELECT name FROM organizations WHERE id = $1`,
    [organizationId]
  );

  if (rows.length === 0) {
    throw httpError('organization_not_found', 'السلسلة غير موجودة', 404);
  }

  const prefs = { ...defaultsOf(ORG_PREFS) };

  const prefRows = await pool.query(
    `SELECT key, value FROM settings WHERE organization_id = $1`,
    [organizationId]
  );

  prefRows.rows.forEach((row) => {
    const def = ORG_PREFS[row.key];
    if (def) prefs[row.key] = parseValue(def, row.value);
  });

  return { settings: { name: rows[0].name || '', ...prefs } };
}

async function getSettings(scope, { tenantId, organizationId, privileged = false } = {}) {
  if (scope === 'platform') {
    const settings = await getPlatformSettings();
    return { settings };
  }

  if (scope === 'tenant') return readTenantSettings(tenantId, { privileged });
  if (scope === 'organization') return readOrgSettings(organizationId);

  throw httpError('invalid_scope', 'نطاق غير معروف', 400);
}

// ═══════════════════════════════════════════════════════════════
//  صلاحيات حسب الحقل (tenant)
// ═══════════════════════════════════════════════════════════════
const STORE_WRITE_ROLES = ['store_admin', 'store_manager'];
const OWNER_ROLES = ['owner', 'org_admin'];

function assertTenantPermissions({ user, tenant, keys }) {
  const role = user?.role;

  if (role === 'developer') return;

  if (['country', 'currency', 'currency_symbol'].some((key) => key in keys)) {
    throw httpError(
      'currency_admin_only',
      'بلد المحل وعملته يُحدَّدان من لوحة الإدارة فقط',
      403
    );
  }

  const isOwnTenant =
    STORE_WRITE_ROLES.includes(role) && String(user?.tenant_id) === String(tenant.id);

  const isOwnerOfTenant =
    OWNER_ROLES.includes(role) &&
    tenant.organization_id &&
    String(user?.organization_id) === String(tenant.organization_id);

  if ('name' in keys) {
    // الاسم: المطوّر فقط (المالك يعيد التسمية عبر مسار الفرع)
    throw httpError('tenant_name_locked', 'اسم المحل يُعدَّل من لوحة المطوّر', 403);
  }

  if (!isOwnTenant && !isOwnerOfTenant) {
    throw httpError('forbidden_scope', 'لا يمكنك تعديل إعدادات هذا المحل', 403);
  }

  const identityKeys = Object.keys(keys).filter((k) => k in TENANT_IDENTITY);
  const prefKeys = Object.keys(keys).filter((k) => k in TENANT_PREFS);

  // بيانات الاتصال/الشعار: مدير المحل أو مالك السلسلة
  if (identityKeys.length > 0 && !isOwnTenant && !isOwnerOfTenant) {
    throw httpError('forbidden_scope', 'لا يمكنك تعديل بيانات المحل', 403);
  }

  // التفضيلات التشغيلية: مدير المحل فقط، مع استثناء ضيق لاختيار
  // وحدة الأساس الافتراضية حتى يستطيع المالك ضبطها من شاشة قوالب الوحدات.
  const ownerAllowedPrefs = new Set(['default_unit_id']);
  const ownerCanEditPrefs =
    isOwnerOfTenant &&
    prefKeys.length > 0 &&
    prefKeys.every((key) => ownerAllowedPrefs.has(key));
  if (prefKeys.length > 0 && !isOwnTenant && !ownerCanEditPrefs) {
    throw httpError('forbidden_scope', 'الإعدادات التشغيلية لمدير المحل فقط', 403);
  }
}

// ═══════════════════════════════════════════════════════════════
//  الكتابة
// ═══════════════════════════════════════════════════════════════
async function updatePlatformSettings(normalized, audit) {
  const entries = Object.entries(normalized);
  const oldSettings = await getPlatformSettings({ force: true });

  // كتابة الإعدادات بسياق المستخدم (developer) بدل الاتصال المميز
  //    حتى تُطبَّق سياسات RLS الخاصة بـ admin_settings بشكل صحيح
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const [key, value] of entries) {
      const serialized = serializeValue(PLATFORM[key], value);

      await client.query(
        `INSERT INTO admin_settings (key, value, updated_at)
 VALUES ($1, $2, NOW())
 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, serialized]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  invalidatePlatformSettingsCache();

  if (typeof audit === 'function') {
    try {
      await audit({
        action: 'update',
        tableName: 'admin_settings',
        newData: normalized,
        oldData: Object.fromEntries(entries.map(([k]) => [k, oldSettings[k]])),
      });
    } catch (err) {
      console.warn('audit failed (non-fatal):', err.message);
    }
  }

  const settings = await getPlatformSettings({ force: true });
  return { settings };
}

async function updateTenantSettings(tenantId, normalized, user, audit) {
  if (!tenantId) throw httpError('tenant_id_required', 'tenant_id مطلوب', 400);

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const tenantRes = await client.query(
      `SELECT id, name, organization_id FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId]
    );

    if (tenantRes.rows.length === 0) {
      throw httpError('tenant_not_found', 'المحل غير موجود', 404);
    }

    const tenant = tenantRes.rows[0];
    assertTenantPermissions({ user, tenant, keys: normalized });

    // ── أعمدة tenants ──
    const identityUpdates = Object.keys(normalized).filter((k) => k in TENANT_IDENTITY);

    if (identityUpdates.length > 0) {
      const sets = [];
      const values = [];

      identityUpdates.forEach((k) => {
        values.push(normalized[k]);
        sets.push(`${k}= $${values.length}`);
      });

      values.push(tenantId);

      await client.query(
        `UPDATE tenants SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${values.length}`,
        values
      );
    }

    // ── مفاتيح settings ──
    const prefUpdates = Object.keys(normalized).filter((k) => k in TENANT_PREFS);
    const cast = await detectValueCast();

    for (const key of prefUpdates) {
      const serialized = serializeValue(TENANT_PREFS[key], normalized[key]);

      await client.query(
        `INSERT INTO settings (tenant_id, key, value, updated_at)
 VALUES ($1, $2, $3${cast}, NOW())
 ON CONFLICT (tenant_id, key)
 DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [tenantId, key, serialized]
      );
    }

    await client.query('COMMIT');

    if (typeof audit === 'function') {
      try {
        await audit({
          action: 'update',
          tableName: 'settings',
          recordId: tenantId,
          newData: normalized,
        });
      } catch (err) {
        console.warn('audit failed (non-fatal):', err.message);
      }
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return readTenantSettings(tenantId);
}

async function updateOrgSettings(organizationId, normalized, user) {
  if (!organizationId) {
    throw httpError('organization_id_required', 'organization_id مطلوب', 400);
  }

  const role = user?.role;
  const isOwnerLike = ['owner', 'org_admin'].includes(role);

  // الاسم: المطوّر فقط
  if ('name' in normalized) {
    if (role !== 'developer') {
      throw httpError('forbidden_scope', 'اسم السلسلة يُعدَّل من المطوّر فقط', 403);
    }

    const { rows } = await pool.query(
      `UPDATE organizations SET name = $1, updated_at = NOW()
 WHERE id = $2 RETURNING name`,
      [normalized.name, organizationId]
    );

    if (rows.length === 0) {
      throw httpError('organization_not_found', 'السلسلة غير موجودة', 404);
    }
  }

  // إعدادات السلسلة (صلاحيات فريق المالك): owner / org_admin / developer
  const prefKeys = Object.keys(normalized).filter((k) => k in ORG_PREFS);

  if (prefKeys.length > 0) {
    if (role !== 'developer' && !isOwnerLike) {
      throw httpError('forbidden_scope', 'غير مصرّح بتعديل إعدادات السلسلة', 403);
    }

    const cast = await detectValueCast();

    for (const key of prefKeys) {
      const serialized = serializeValue(ORG_PREFS[key], normalized[key]);

      const updated = await pool.query(
        `UPDATE settings SET value = $3${cast}, updated_at = NOW()
 WHERE organization_id = $1 AND key = $2`,
        [organizationId, key, serialized]
      );

      if (updated.rowCount === 0) {
        await pool.query(
          `INSERT INTO settings (organization_id, key, value, updated_at)
 VALUES ($1, $2, $3${cast}, NOW())`,
          [organizationId, key, serialized]
        );
      }
    }
  }

  return readOrgSettings(organizationId);
}

async function updateSettings(scope, patch, { tenantId, organizationId, user, audit } = {}) {
  const normalized = validatePatch(scope, patch);

  if (scope === 'platform') return updatePlatformSettings(normalized, audit);
  if (scope === 'tenant') return updateTenantSettings(tenantId, normalized, user, audit);
  if (scope === 'organization') return updateOrgSettings(organizationId, normalized, user);

  throw httpError('invalid_scope', 'نطاق غير معروف', 400);
}

module.exports = {
  getSettings,
  updateSettings,
  readTenantSettings,
  readOrgSettings,
};
