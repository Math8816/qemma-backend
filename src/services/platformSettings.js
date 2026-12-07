// ═══════════════════════════════════════════════════════════════
//  src/services/platformSettings.js
//  إعدادات المنصة (admin_settings) — قراءة مميزة + كاش 15s
//
//  ⚠️ RLS على admin_settings = للمطوّر فقط ⇒ القراءة الداخلية
//     (الصيانة / public settings) تحتاج اتصالًا مميزًا.
// ═══════════════════════════════════════════════════════════════

const { PLATFORM, CURRENCIES } = require('./settings/registry');

// 💱 ضبط فواصل الحساب المالي حسب عملة المنصة
function applyCurrencyDecimals(settings) {
  try {
    const meta = CURRENCIES[settings?.currency] || CURRENCIES.OMR;
    const { setCurrencyDecimals } = require('../utils/money');
    if (typeof setCurrencyDecimals === 'function') {
      setCurrencyDecimals(meta.decimals);
    }
  } catch (err) {
    console.warn('⚠️ currency decimals not applied:', err.message);
  }
}

let pool;
try {
  pool = require('../db-service');
} catch {
  pool = require('../db');
}

const TTL_MS = 15 * 1000;

let cache = { at: 0, data: null };
let inflight = null;

function defaults() {
  const out = {};
  Object.entries(PLATFORM).forEach(([k, def]) => {
    out[k] = def.default;
  });
  return out;
}

function coerce(type, raw, fallback) {
  if (raw === null || raw === undefined) return fallback;

  if (type === 'boolean') {
    if (raw === 'true' || raw === true) return true;
    if (raw === 'false' || raw === false) return false;
    return fallback;
  }
  if (type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }
  if (type === 'object') {
    try {
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return fallback;
    }
  }
  return String(raw);
}

async function load() {
  const out = defaults();

  try {
    const { rows } = await pool.query('SELECT key, value FROM admin_settings');

    for (const row of rows) {
      const def = PLATFORM[row.key];
      if (!def) continue;
      out[row.key] = coerce(def.type, row.value, def.default);
    }
  } catch (err) {
    console.error('⚠️ platformSettings load failed:', err.message);
  }

  return out;
}

async function getPlatformSettings({ force = false } = {}) {
  const fresh = Date.now() - cache.at < TTL_MS;

  if (!force && fresh && cache.data) return cache.data;
  if (inflight) return inflight;

  inflight = load()
    .then((data) => {
      cache = { at: Date.now(), data };
      applyCurrencyDecimals(data);
      return data;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

function invalidatePlatformSettingsCache() {
  cache = { at: 0, data: null };
}

module.exports = {
  getPlatformSettings,
  invalidatePlatformSettingsCache,
};
