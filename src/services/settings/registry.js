// ═══════════════════════════════════════════════════════════════
//  src/services/settings/registry.js
//  عقد مفاتيح الإعدادات: النوع · الافتراضي · التحقق · المستهلك
// أي مفتاح جديد يُضاف هنا فقط.
// ═══════════════════════════════════════════════════════════════

const isNonEmptyString = (v, max = 255) =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

// عملة المنصة الواحدة (يغيّرها المطوّر)
const CURRENCIES = {
  EGP: { code: 'EGP', ar: 'ج.م', en: 'EGP', decimals: 2 },
  AED: { code: 'AED', ar: 'د.إ', en: 'AED', decimals: 2 },
  OMR: { code: 'OMR', ar: 'ر.ع', en: 'OMR', decimals: 3 },
};

const CURRENCY_CODES = Object.keys(CURRENCIES);

// أسعار الباقات لكل عملة — يحرّرها المطوّر من لوحة الإدارة
const DEFAULT_PLAN_PRICES = {
  EGP: {
    trial: { monthly: 0, annual: 0 },
    standard: { monthly: 240, annual: 2400 },
    standard_plus: { monthly: 360, annual: 3600 },
    premium: { monthly: 1000, annual: 10000 },
    enterprise: { monthly: 2000, annual: 20000 },
  },
  AED: {
    trial: { monthly: 0, annual: 0 },
    standard: { monthly: 50, annual: 600 },
    standard_plus: { monthly: 83.3, annual: 1000 },
    premium: { monthly: 125, annual: 1500 },
    enterprise: { monthly: 166.7, annual: 2000 },
  },
  OMR: {
    trial: { monthly: 0, annual: 0 },
    standard: { monthly: 5, annual: 60 },
    standard_plus: { monthly: 8.33, annual: 100 },
    premium: { monthly: 12.5, annual: 150 },
    enterprise: { monthly: 16.67, annual: 200 },
  },
};

const PLATFORM = {
  teamRolePermissions: {
    type: 'object',
    default: {},
    check: (v) => v && typeof v === 'object' && !Array.isArray(v),
    error: 'invalid_team_role_permissions',
    consumers: ['platform team sidebar'],
  },
  planConfig: {
    type: 'object',
    default: {},
    check: (v) => v && typeof v === 'object' && !Array.isArray(v),
    error: 'invalid_plan_config',
    consumers: ['plan limits', 'feature gating', 'protected routes'],
  },
  planPrices: {
    type: 'object',
    default: DEFAULT_PLAN_PRICES,
    check: (v) =>
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.keys(v).every((code) =>
        CURRENCY_CODES.includes(code) &&
        v[code] &&
        typeof v[code] === 'object' &&
        !Array.isArray(v[code])
      ),
    error: 'invalid_plan_prices',
    consumers: ['pricing page', 'subscription renewal', 'org billing'],
  },
  themeColors: {
    type: 'object',
    default: {},
    check: (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
      return Object.entries(v).every(
        ([mode, colors]) =>
          ['light', 'dark'].includes(mode) &&
          colors &&
          typeof colors === 'object' &&
          !Array.isArray(colors) &&
          Object.values(colors).every(
            (color) => typeof color === 'string' && HEX_COLOR_RE.test(color)
          )
      );
    },
    error: 'invalid_theme_colors',
    consumers: ['public settings', 'theme'],
  },
  currency: {
    type: 'string',
    default: 'EGP',
    check: (v) => CURRENCY_CODES.includes(v),
    error: 'invalid_currency',
    consumers: ['money', 'i18n common.currency', 'print', 'plans'],
  },
  siteName: {
    type: 'string',
    default: 'منصة القمة',
    check: (v) => isNonEmptyString(v, 120),
    error: 'invalid_site_name',
    consumers: ['public settings', 'landing'],
  },
  siteEmail: {
    type: 'string',
    default: '',
    check: (v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
    error: 'invalid_site_email',
    consumers: ['public settings', 'landing contact', 'contact page'],
  },
  contactPhone: {
    type: 'string',
    default: '01065110800',
    check: (v) => typeof v === 'string' && v.length <= 30,
    error: 'invalid_contact_phone',
    consumers: ['public settings', 'landing contact', 'contact page'],
  },
  contactWhatsapp: {
    type: 'string',
    default: '01128623521',
    check: (v) => typeof v === 'string' && v.length <= 30,
    error: 'invalid_contact_whatsapp',
    consumers: ['public settings', 'landing contact', 'contact page'],
  },
  contactAddress: {
    type: 'string',
    default: 'مصر',
    check: (v) => typeof v === 'string' && v.length <= 200,
    error: 'invalid_contact_address',
    consumers: ['public settings', 'landing contact', 'contact page'],
  },
  contactAddressEn: {
    type: 'string',
    default: 'Egypt',
    check: (v) => typeof v === 'string' && v.length <= 200,
    error: 'invalid_contact_address_en',
    consumers: ['public settings', 'landing contact', 'contact page'],
  },
  maintenanceMode: {
    type: 'boolean',
    default: false,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_maintenance_mode',
    consumers: ['middleware/maintenance'],
  },
  allowRegistration: {
    type: 'boolean',
    default: true,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_allow_registration',
    consumers: ['routes/auth'],
  },
  maxStores: {
    type: 'number',
    default: 100,
    check: (v) => Number.isInteger(v) && v >= 1 && v <= 100000,
    error: 'invalid_max_stores',
    consumers: ['routes/auth'],
  },
  defaultPlan: {
    type: 'string',
    default: 'trial',
    check: (v) => ['trial', 'basic', 'pro', 'enterprise'].includes(v),
    error: 'invalid_default_plan',
    consumers: [],
  },
  autoBackupEnabled: {
    type: 'boolean',
    default: true,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_auto_backup_enabled',
    consumers: ['admin platform backups'],
  },
  autoBackupIntervalHours: {
    type: 'number',
    default: 24,
    check: (v) => Number.isInteger(v) && v >= 1 && v <= 168,
    error: 'invalid_auto_backup_interval',
    consumers: ['admin platform backup scheduler'],
  },
  autoBackupKeep: {
    type: 'number',
    default: 10,
    check: (v) => Number.isInteger(v) && v >= 1 && v <= 50,
    error: 'invalid_auto_backup_keep',
    consumers: ['admin platform backups retention'],
  },
};

// حقول tenants (أعمدة)
const TENANT_IDENTITY = {
  name: {
    type: 'string',
    default: '',
    check: (v) => isNonEmptyString(v, 120),
    error: 'invalid_store_name',
    consumers: ['navbar', 'invoices', 'print'],
  },
  phone: {
    type: 'string',
    default: '',
    check: (v) => v === '' || (typeof v === 'string' && v.length <= 30),
    error: 'invalid_phone',
    consumers: ['print', 'invoices'],
  },
  address: {
    type: 'string',
    default: '',
    check: (v) => v === '' || (typeof v === 'string' && v.length <= 500),
    error: 'invalid_address',
    consumers: ['print'],
  },
  email: {
    type: 'string',
    default: '',
    check: (v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
    error: 'invalid_email',
    consumers: [],
  },
  logo: {
    type: 'string',
    default: '',
    check: (v) => v === '' || (typeof v === 'string' && v.length <= 2048),
    error: 'invalid_logo',
    consumers: ['print', 'navbar'],
  },
};

// تفضيلات settings (key/value)
const TENANT_PREFS = {
  country: {
    type: 'string',
    default: '',
    check: (v) => v === '' || ['EG', 'OM', 'AE'].includes(String(v).toUpperCase()),
    error: 'invalid_country',
    consumers: ['store currency', 'trial demo data', 'admin store settings'],
  },
  default_unit_id: {
    type: 'string',
    default: '',
    check: (v) =>
      v === '' ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v)),
    error: 'invalid_default_unit_id',
    consumers: ['new product base unit'],
  },
  role_permissions: {
    type: 'object',
    default: {},
    check: (v) => v && typeof v === 'object' && !Array.isArray(v),
    error: 'invalid_role_permissions',
    consumers: ['hasPermission', 'sidebar', 'route guards'],
  },
  role_menus: {
    type: 'object',
    default: {},
    check: (v) => v && typeof v === 'object' && !Array.isArray(v),
    error: 'invalid_role_menus',
    consumers: ['sidebar visibility per role'],
  },
  tax_rate: {
    type: 'number',
    default: 15,
    check: (v) => typeof v === 'number' && v >= 0 && v <= 100,
    error: 'invalid_tax_rate',
    consumers: ['sales'],
  },
  currency: {
    type: 'string',
    default: 'EGP',
    check: (v) => typeof v === 'string' && v.length >= 2 && v.length <= 8,
    error: 'invalid_currency',
    consumers: ['print', 'pos'],
  },
  currency_symbol: {
    type: 'string',
    default: 'ج.م',
    check: (v) => typeof v === 'string' && v.length <= 10,
    error: 'invalid_currency_symbol',
    consumers: ['print'],
  },
  invoice_header: {
    type: 'string',
    default: '',
    check: (v) => typeof v === 'string' && v.length <= 1000,
    error: 'invalid_invoice_header',
    consumers: ['print'],
  },
  invoice_footer: {
    type: 'string',
    default: '',
    check: (v) => typeof v === 'string' && v.length <= 1000,
    error: 'invalid_invoice_footer',
    consumers: ['print'],
  },
  low_stock_alert: {
    type: 'boolean',
    default: true,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_low_stock_alert',
    consumers: [],
  },
  notify_sales: {
    type: 'boolean',
    default: true,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_notify_sales',
    consumers: [],
  },
  notify_customers: {
    type: 'boolean',
    default: false,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_notify_customers',
    consumers: [],
  },
  notify_email: {
    type: 'boolean',
    default: true,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_notify_email',
    consumers: [],
  },
  auto_backup: {
    type: 'boolean',
    default: true,
    check: (v) => typeof v === 'boolean',
    error: 'invalid_auto_backup',
    consumers: ['backup'],
  },
};

const ORGANIZATION = {
  name: {
    type: 'string',
    default: '',
    check: (v) => isNonEmptyString(v, 120),
    error: 'invalid_org_name',
    consumers: ['owner header', 'branches'],
  },
};

// إعدادات السلسلة غير الاسمية (تُخزَّن في settings.organization_id)
const ORG_PREFS = {
  teamRolePermissions: {
    type: 'object',
    default: {},
    check: (v) => v && typeof v === 'object' && !Array.isArray(v),
    error: 'invalid_org_team_permissions',
    consumers: ['owner team sidebar'],
  },
};

const ALL_TENANT = { ...TENANT_IDENTITY, ...TENANT_PREFS };

module.exports = {
  PLATFORM,
  CURRENCIES,
  CURRENCY_CODES,
  DEFAULT_PLAN_PRICES,
  TENANT_IDENTITY,
  TENANT_PREFS,
  TENANT_ALL: ALL_TENANT,
  ORGANIZATION,
  ORG_PREFS,
};
