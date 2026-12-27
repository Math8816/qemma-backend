// Data onboarding import engine (phase 1: master data).
// Runs through the privileged service pool so platform support roles can
// operate on a selected tenant without changing global RLS policies.

const path = require('path');
const XLSX = require('xlsx');
const servicePool = require('../db-service');

const MAX_ROWS = 10000;
const ALLOWED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];

class ImportError extends Error {
  constructor(code, message, { status = 400, errors = [], stats = null } = {}) {
    super(message);
    this.name = 'ImportError';
    this.code = code;
    this.status = status;
    this.errors = errors;
    this.stats = stats;
  }
}

const FIELD = {
  name: {
    key: 'name',
    label: 'name',
    labelAr: 'الاسم',
    type: 'text',
    aliases: ['name', 'category_name', 'category', 'company_name', 'company', 'supplier_name', 'product_name', 'product', 'الاسم', 'التصنيف', 'اسم التصنيف', 'الشركة', 'اسم الشركة', 'المورد', 'اسم المورد', 'المنتج', 'اسم المنتج'],
    sample: 'Example',
  },
  description: { key: 'description', label: 'description', labelAr: 'الوصف', type: 'text', aliases: ['description', 'desc', 'الوصف', 'وصف'], sample: 'Optional description' },
  color: { key: 'color', label: 'color', labelAr: 'اللون', type: 'text', aliases: ['color', 'colour', 'اللون', 'لون'], sample: '#3b82f6' },
  is_active: { key: 'is_active', label: 'is_active', labelAr: 'نشط', type: 'bool', aliases: ['is_active', 'active', 'status', 'نشط', 'مفعل', 'فعال', 'الحالة'], sample: 'true' },
  phone: { key: 'phone', label: 'phone', labelAr: 'الهاتف', type: 'text', aliases: ['phone', 'mobile', 'telephone', 'الهاتف', 'هاتف', 'الجوال', 'رقم الهاتف'], sample: '0500000000' },
  email: { key: 'email', label: 'email', labelAr: 'البريد', type: 'text', aliases: ['email', 'e-mail', 'البريد', 'البريد الإلكتروني', 'ايميل'], sample: 'example@example.com' },
  website: { key: 'website', label: 'website', labelAr: 'الموقع', type: 'text', aliases: ['website', 'site', 'web', 'الموقع', 'الموقع الإلكتروني'], sample: 'https://example.com' },
  address: { key: 'address', label: 'address', labelAr: 'العنوان', type: 'text', aliases: ['address', 'location', 'العنوان', 'العنوان الكامل'], sample: 'Riyadh' },
  tax_id: { key: 'tax_id', label: 'tax_id', labelAr: 'الرقم الضريبي', type: 'text', aliases: ['tax_id', 'tax_number', 'vat', 'الرقم الضريبي', 'الرقم الضريبي للمنشأة'], sample: '300000000000003' },
  category_name: { key: 'category_name', label: 'category_name', labelAr: 'اسم التصنيف', type: 'text', aliases: ['category_name', 'category', 'التصنيف', 'اسم التصنيف', 'تصنيف'], sample: 'Painkillers' },
  company_name: { key: 'company_name', label: 'company_name', labelAr: 'اسم الشركة', type: 'text', aliases: ['company_name', 'company', 'الشركة', 'اسم الشركة', 'شركة'], sample: 'Example Pharma' },
  opening_balance: { key: 'opening_balance', label: 'opening_balance', labelAr: 'الرصيد الافتتاحي', type: 'number', aliases: ['opening_balance', 'opening', 'balance', 'الرصيد الافتتاحي', 'رصيد افتتاحي', 'الرصيد'], sample: '0' },
  credit_limit: { key: 'credit_limit', label: 'credit_limit', labelAr: 'حد الائتمان', type: 'number', aliases: ['credit_limit', 'limit', 'حد الائتمان', 'الحد الائتماني'], sample: '0' },
  full_name: { key: 'full_name', label: 'full_name', labelAr: 'الاسم الكامل', type: 'text', aliases: ['full_name', 'name', 'customer_name', 'sales_rep_name', 'rep_name', 'الاسم', 'الاسم الكامل', 'اسم العميل', 'العميل', 'اسم المندوب', 'المندوب'], sample: 'Example Customer' },
  sales_rep_name: { key: 'sales_rep_name', label: 'sales_rep_name', labelAr: 'اسم المندوب', type: 'text', aliases: ['sales_rep_name', 'sales_rep', 'rep_name', 'sales_rep_full_name', 'اسم المندوب', 'المندوب', 'مندوب البيع'], sample: 'Example Rep' },
  sales_rep_phone: { key: 'sales_rep_phone', label: 'sales_rep_phone', labelAr: 'هاتف المندوب', type: 'text', aliases: ['sales_rep_phone', 'rep_phone', 'مندوب_هاتف', 'هاتف المندوب', 'جوال المندوب'], sample: '0500000000' },
};

const TYPE_DEFINITIONS = {
  categories: {
    table: 'categories',
    label: 'Categories',
    labelAr: 'التصنيفات',
    fields: [FIELD.name, FIELD.description, FIELD.color, FIELD.is_active],
    required: ['name'],
    sample: ['Painkillers', 'Pain relief products', '#3b82f6', 'true'],
  },
  companies: {
    table: 'companies',
    label: 'Companies',
    labelAr: 'الشركات',
    fields: [FIELD.name, FIELD.phone, FIELD.email, FIELD.website, FIELD.address, FIELD.tax_id, FIELD.is_active],
    required: ['name'],
    sample: ['Example Pharma', '0500000000', 'company@example.com', 'https://example.com', 'Riyadh', '300000000000003', 'true'],
  },
  suppliers: {
    table: 'suppliers',
    label: 'Suppliers',
    labelAr: 'الموردون',
    fields: [FIELD.name, FIELD.phone, FIELD.email, FIELD.address, FIELD.category_name, FIELD.opening_balance, FIELD.is_active],
    required: ['name'],
    sample: ['Example Supplier', '0500000000', 'supplier@example.com', 'Riyadh', 'Painkillers', '0', 'true'],
  },
  sales_reps: {
    table: 'sales_reps',
    label: 'Sales Reps',
    labelAr: 'مندوبو البيع',
    fields: [FIELD.full_name, FIELD.phone, FIELD.email, FIELD.is_active],
    required: ['full_name'],
    sample: ['Example Rep', '0500000000', 'rep@example.com', 'true'],
  },
  customers: {
    table: 'customers',
    label: 'Customers',
    labelAr: 'العملاء',
    fields: [FIELD.full_name, FIELD.phone, FIELD.email, FIELD.address, FIELD.sales_rep_name, FIELD.sales_rep_phone, FIELD.opening_balance, FIELD.credit_limit, FIELD.is_active],
    required: ['full_name'],
    sample: ['Example Customer', '0500000000', 'customer@example.com', 'Riyadh', 'Example Rep', '0500000000', '0', '0', 'true'],
  },
  products: {
    table: 'products',
    label: 'Products',
    labelAr: 'المنتجات',
    fields: [FIELD.name, FIELD.category_name, FIELD.company_name],
    required: ['name'],
    sample: ['Example Product', 'Painkillers', 'Example Pharma'],
  },
};

const ORDER = ['categories', 'companies', 'suppliers', 'sales_reps', 'customers', 'products'];

function normalizeHeader(value) {
  return String(value ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-/]+/g, '_')
    .replace(/[^\p{L}\p{N}_]/gu, '');
}

function normalizeName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function textValue(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function requiredText(row, key, label) {
  const value = textValue(row[key]);
  if (!value) {
    const err = new Error(`${label} is required`);
    err.field = key;
    throw err;
  }
  return value;
}

function parseBool(value, fallback) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'y', 'نعم', 'نشط', 'مفعل', 'فعال', 'active'].includes(normalized)) return true;
  if (['false', '0', 'no', 'n', 'لا', 'غير نشط', 'معطل', 'inactive', 'disabled'].includes(normalized)) return false;
  const err = new Error(`is_active must be true/false (${value})`);
  err.field = 'is_active';
  throw err;
}

function parseNumber(value, key, label, { allowNegative = true } = {}) {
  if (value === null || value === undefined || String(value).trim() === '') return undefined;
  const normalized = String(value).replace(/,/g, '').replace(/\s+/g, '').trim();
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    const err = new Error(`${label} must be a number (${value})`);
    err.field = key;
    throw err;
  }
  if (!allowNegative && parsed < 0) {
    const err = new Error(`${label} cannot be negative`);
    err.field = key;
    throw err;
  }
  return parsed;
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function sanitizeFileName(name) {
  return path.basename(String(name || 'upload')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 180);
}

function buildHeaderMap(def) {
  const map = new Map();
  for (const field of def.fields) {
    for (const alias of [field.key, ...(field.aliases || [])]) {
      map.set(normalizeHeader(alias), field.key);
    }
  }
  return map;
}

function parseSpreadsheet(buffer, fileName, def) {
  if (!buffer || buffer.length === 0) {
    throw new ImportError('empty_file', 'The uploaded file is empty');
  }

  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    throw new ImportError('invalid_file_type', 'Only .xlsx, .xls and .csv files are allowed');
  }

  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', raw: true, cellDates: false });
  } catch (err) {
    throw new ImportError('invalid_file', 'The file could not be read as a spreadsheet');
  }

  const firstSheetName = workbook.SheetNames?.[0];
  const sheet = firstSheetName ? workbook.Sheets[firstSheetName] : null;
  if (!sheet) throw new ImportError('empty_file', 'The uploaded file contains no sheets');

  const matrix = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: false,
  });

  const headerRowIndex = matrix.findIndex((row) =>
    Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
  );
  if (headerRowIndex < 0) throw new ImportError('empty_file', 'The uploaded file contains no rows');

  const headers = matrix[headerRowIndex];
  const headerMap = buildHeaderMap(def);
  const columns = new Map();
  for (let i = 0; i < headers.length; i += 1) {
    const canonical = headerMap.get(normalizeHeader(headers[i]));
    if (!canonical) continue;
    if (columns.has(canonical)) {
      throw new ImportError('duplicate_column', `Column "${headers[i]}" maps to more than one field`);
    }
    columns.set(canonical, i);
  }

  const missing = def.required.filter((key) => !columns.has(key));
  if (missing.length > 0) {
    const labels = missing.map((key) => def.fields.find((f) => f.key === key)?.label || key);
    throw new ImportError('missing_columns', `Missing required column(s): ${labels.join(', ')}`, {
      errors: labels.map((label) => ({ field: label, message: 'Missing required column' })),
    });
  }

  const rows = [];
  for (let i = headerRowIndex + 1; i < matrix.length; i += 1) {
    const source = matrix[i];
    if (!Array.isArray(source) || !source.some((cell) => String(cell ?? '').trim() !== '')) continue;

    const row = { __row: i + 1 };
    for (const [canonical, index] of columns.entries()) {
      row[canonical] = source[index] ?? '';
    }
    rows.push(row);
  }

  if (rows.length === 0) throw new ImportError('empty_file', 'The uploaded file contains no data rows');
  if (rows.length > MAX_ROWS) {
    throw new ImportError('too_many_rows', `Maximum ${MAX_ROWS} rows are allowed per file`);
  }

  return { rows, fileName: sanitizeFileName(fileName) };
}

async function loadContext(client, tenant) {
  const ctx = {
    tenantId: tenant.id,
    organizationId: tenant.organization_id || null,
    categories: { byName: new Map() },
    companies: { byName: new Map() },
    salesReps: { byName: new Map(), byPhone: new Map() },
    suppliers: { byName: new Map() },
    customers: { byName: new Map(), byPhone: new Map() },
    products: { byName: new Map() },
    created: { categories: 0, companies: 0, salesReps: 0 },
    rowCreated: [],
  };

  const [categories, companies, salesReps, suppliers, customers, products] = await Promise.all([
    client.query(`SELECT id, name, description, color, is_active FROM categories WHERE tenant_id = $1`, [tenant.id]),
    client.query(`SELECT id, name, phone, email, website, address, tax_id, is_active FROM companies WHERE tenant_id = $1`, [tenant.id]),
    client.query(`SELECT id, full_name, phone, email, is_active FROM sales_reps WHERE tenant_id = $1`, [tenant.id]),
    client.query(`SELECT id, name, phone, email, address, category_id, opening_balance, balance, is_active FROM suppliers WHERE tenant_id = $1`, [tenant.id]),
    client.query(`SELECT id, full_name, phone, email, address, sales_rep_id, opening_balance, balance, credit_limit, is_active FROM customers WHERE tenant_id = $1`, [tenant.id]),
    client.query(`SELECT id, name, category_id, company_id FROM products WHERE tenant_id = $1`, [tenant.id]),
  ]);

  for (const row of categories.rows) ctx.categories.byName.set(normalizeName(row.name), row);
  for (const row of companies.rows) ctx.companies.byName.set(normalizeName(row.name), row);
  for (const row of salesReps.rows) {
    ctx.salesReps.byName.set(normalizeName(row.full_name), row);
    if (row.phone) ctx.salesReps.byPhone.set(normalizeName(row.phone), row);
  }
  for (const row of suppliers.rows) ctx.suppliers.byName.set(normalizeName(row.name), row);
  for (const row of customers.rows) {
    ctx.customers.byName.set(normalizeName(row.full_name), row);
    if (row.phone) ctx.customers.byPhone.set(normalizeName(row.phone), row);
  }
  for (const row of products.rows) ctx.products.byName.set(normalizeName(row.name), row);

  return ctx;
}

async function resolveCategory(client, ctx, rawName, allowCreate = true) {
  const name = textValue(rawName);
  if (!name) return null;
  const key = normalizeName(name);
  let record = ctx.categories.byName.get(key);
  if (!record && allowCreate) {
    const result = await client.query(
      `INSERT INTO categories (name, tenant_id, organization_id, is_active)
       VALUES ($1, $2, $3, true)
       RETURNING id, name, description, color, is_active`,
      [name, ctx.tenantId, ctx.organizationId]
    );
    record = result.rows[0];
    ctx.categories.byName.set(key, record);
    ctx.created.categories += 1;
    ctx.rowCreated.push({ type: 'categories', key });
  }
  return record || null;
}

async function resolveCompany(client, ctx, rawName, allowCreate = true) {
  const name = textValue(rawName);
  if (!name) return null;
  const key = normalizeName(name);
  let record = ctx.companies.byName.get(key);
  if (!record && allowCreate) {
    const result = await client.query(
      `INSERT INTO companies (name, tenant_id, organization_id, is_active)
       VALUES ($1, $2, $3, true)
       RETURNING id, name, phone, email, website, address, tax_id, is_active`,
      [name, ctx.tenantId, ctx.organizationId]
    );
    record = result.rows[0];
    ctx.companies.byName.set(key, record);
    ctx.created.companies += 1;
    ctx.rowCreated.push({ type: 'companies', key });
  }
  return record || null;
}

async function resolveSalesRep(client, ctx, rawName, rawPhone, { allowCreate = true } = {}) {
  const name = textValue(rawName);
  const phone = textValue(rawPhone);
  if (!name && !phone) return null;

  if (phone) {
    const byPhone = ctx.salesReps.byPhone.get(normalizeName(phone));
    if (byPhone) return byPhone;
  }

  if (!name) {
    const err = new Error('sales_rep_name is required when sales_rep_phone is provided for a new rep');
    err.field = 'sales_rep_name';
    throw err;
  }

  const key = normalizeName(name);
  let record = ctx.salesReps.byName.get(key);
  if (!record && allowCreate) {
    const result = await client.query(
      `INSERT INTO sales_reps (full_name, phone, email, tenant_id, organization_id, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id, full_name, phone, email, is_active`,
      [name, phone || null, null, ctx.tenantId, ctx.organizationId]
    );
    record = result.rows[0];
    ctx.salesReps.byName.set(key, record);
    if (record.phone) ctx.salesReps.byPhone.set(normalizeName(record.phone), record);
    ctx.created.salesReps += 1;
    ctx.rowCreated.push({
      type: 'salesReps',
      key,
      phoneKey: record.phone ? normalizeName(record.phone) : null,
    });
  }
  return record || null;
}

function buildChanges(existing, patch) {
  const changes = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const oldValue = existing[key];
    if (typeof value === 'number') {
      if (Number(oldValue) !== value) changes[key] = value;
    } else if (typeof value === 'boolean') {
      if (Boolean(oldValue) !== value) changes[key] = value;
    } else if (String(oldValue ?? '') !== String(value)) {
      changes[key] = value;
    }
  }
  return changes;
}

async function updateRecord(client, table, id, changes) {
  const keys = Object.keys(changes);
  if (keys.length === 0) return false;
  const sets = keys.map((key, index) => `"${key}" = $${index + 1}`);
  const values = keys.map((key) => changes[key]);
  values.push(id);
  await client.query(
    `UPDATE "${table}" SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${values.length}`,
    values
  );
  return true;
}

async function importCategory(client, ctx, row) {
  const name = requiredText(row, 'name', 'name');
  const key = normalizeName(name);
  const existing = ctx.categories.byName.get(key);
  const patch = {
    name,
    description: textValue(row.description) || undefined,
    color: textValue(row.color) || undefined,
    is_active: parseBool(row.is_active, undefined),
  };

  if (existing) {
    const changes = buildChanges(existing, patch);
    const updated = await updateRecord(client, 'categories', existing.id, changes);
    return { status: updated ? 'updated' : 'skipped' };
  }

  const result = await client.query(
    `INSERT INTO categories (name, description, color, is_active, tenant_id, organization_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, name, description, color, is_active`,
    [name, patch.description || null, patch.color || null, patch.is_active ?? true, ctx.tenantId, ctx.organizationId]
  );
  ctx.categories.byName.set(key, result.rows[0]);
  return { status: 'inserted' };
}

async function importCompany(client, ctx, row) {
  const name = requiredText(row, 'name', 'name');
  const key = normalizeName(name);
  const existing = ctx.companies.byName.get(key);
  const patch = {
    name,
    phone: textValue(row.phone) || undefined,
    email: textValue(row.email) || undefined,
    website: textValue(row.website) || undefined,
    address: textValue(row.address) || undefined,
    tax_id: textValue(row.tax_id) || undefined,
    is_active: parseBool(row.is_active, undefined),
  };

  if (existing) {
    const changes = buildChanges(existing, patch);
    const updated = await updateRecord(client, 'companies', existing.id, changes);
    return { status: updated ? 'updated' : 'skipped' };
  }

  const result = await client.query(
    `INSERT INTO companies (name, phone, email, website, address, tax_id, is_active, tenant_id, organization_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, name, phone, email, website, address, tax_id, is_active`,
    [name, patch.phone || null, patch.email || null, patch.website || null, patch.address || null, patch.tax_id || null, patch.is_active ?? true, ctx.tenantId, ctx.organizationId]
  );
  ctx.companies.byName.set(key, result.rows[0]);
  return { status: 'inserted' };
}

async function importSupplier(client, ctx, row) {
  const name = requiredText(row, 'name', 'name');
  const key = normalizeName(name);
  const existing = ctx.suppliers.byName.get(key);
  const openingBalance = parseNumber(row.opening_balance, 'opening_balance', 'opening_balance');
  const isActive = parseBool(row.is_active, undefined);
  const category = await resolveCategory(client, ctx, row.category_name);
  const patch = {
    name,
    phone: textValue(row.phone) || undefined,
    email: textValue(row.email) || undefined,
    address: textValue(row.address) || undefined,
    category_id: category?.id ?? undefined,
    is_active: isActive,
  };

  if (existing) {
    const oldOpening = Number(existing.opening_balance) || 0;
    const oldBalance = Number(existing.balance) || 0;
    const openingDiff = openingBalance === undefined ? 0 : roundMoney(openingBalance - oldOpening);
    patch.opening_balance = openingBalance === undefined ? undefined : openingBalance;
    patch.balance = openingBalance === undefined ? undefined : roundMoney(oldBalance + openingDiff);
    const changes = buildChanges(existing, patch);
    const updated = await updateRecord(client, 'suppliers', existing.id, changes);

    if (openingDiff !== 0) {
      const amount = Math.abs(openingDiff);
      const debit = openingDiff < 0 ? amount : 0;
      const credit = openingDiff > 0 ? amount : 0;
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1, $2, $3, 'supplier', 'adjustment', NULL, NULL,
                 $4, $5, $6, $7, $8)`,
        [
          ctx.tenantId, ctx.organizationId, existing.id, debit, credit,
          `تصحيح رصيد افتتاحي - ${name}: ${oldOpening.toFixed(2)} → ${openingBalance.toFixed(2)}`,
          new Date().toISOString().split('T')[0],
          JSON.stringify({ source: 'opening_balance_update', importer: 'data_import', old_balance: oldOpening, new_balance: openingBalance, difference: openingDiff }),
        ]
      );
    }

    existing.opening_balance = patch.opening_balance ?? existing.opening_balance;
    existing.balance = patch.balance ?? existing.balance;
    if (category) existing.category_id = category.id;
    return { status: updated ? 'updated' : 'skipped' };
  }

  const opening = openingBalance ?? 0;
  const result = await client.query(
    `INSERT INTO suppliers
       (name, phone, email, address, category_id, opening_balance, balance, total_paid, tenant_id, organization_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10)
     RETURNING id, name, phone, email, address, category_id, opening_balance, balance, is_active`,
    [name, patch.phone || null, patch.email || null, patch.address || null, category?.id || null, opening, opening, ctx.tenantId, ctx.organizationId, patch.is_active ?? true]
  );
  ctx.suppliers.byName.set(key, result.rows[0]);
  if (opening !== 0) {
    const amount = Math.abs(opening);
    const debit = opening < 0 ? amount : 0;
    const credit = opening > 0 ? amount : 0;
    await client.query(
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata)
       VALUES ($1, $2, $3, 'supplier', 'opening', NULL, NULL,
               $4, $5, $6, $7, $8)`,
      [
        ctx.tenantId, ctx.organizationId, result.rows[0].id, debit, credit,
        `رصيد افتتاحي - ${name}`,
        new Date().toISOString().split('T')[0],
        JSON.stringify({ source: 'opening_balance', importer: 'data_import' }),
      ]
    );
  }
  return { status: 'inserted' };
}

async function importSalesRep(client, ctx, row) {
  const fullName = requiredText(row, 'full_name', 'full_name');
  const name = textValue(fullName);
  const phone = textValue(row.phone) || null;
  const key = normalizeName(name);
  let existing = phone ? ctx.salesReps.byPhone.get(normalizeName(phone)) : null;
  if (!existing) existing = ctx.salesReps.byName.get(key);
  const patch = {
    full_name: name,
    phone: phone || undefined,
    email: textValue(row.email) || undefined,
    is_active: parseBool(row.is_active, undefined),
  };

  if (existing) {
    const changes = buildChanges(existing, patch);
    const updated = await updateRecord(client, 'sales_reps', existing.id, changes);
    if (phone && existing.phone !== phone) {
      const oldPhone = existing.phone;
      if (oldPhone) ctx.salesReps.byPhone.delete(normalizeName(oldPhone));
      ctx.salesReps.byPhone.set(normalizeName(phone), { ...existing, ...changes });
    }
    if (existing.full_name) ctx.salesReps.byName.set(normalizeName(name), { ...existing, ...changes });
    return { status: updated ? 'updated' : 'skipped' };
  }

  const result = await client.query(
    `INSERT INTO sales_reps (full_name, phone, email, tenant_id, organization_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, full_name, phone, email, is_active`,
    [name, phone, patch.email || null, ctx.tenantId, ctx.organizationId, patch.is_active ?? true]
  );
  ctx.salesReps.byName.set(key, result.rows[0]);
  if (phone) ctx.salesReps.byPhone.set(normalizeName(phone), result.rows[0]);
  return { status: 'inserted' };
}

async function importCustomer(client, ctx, row) {
  const fullName = requiredText(row, 'full_name', 'full_name');
  const name = textValue(fullName);
  const phone = textValue(row.phone) || null;
  const key = normalizeName(name);
  let existing = phone ? ctx.customers.byPhone.get(normalizeName(phone)) : null;
  if (!existing) existing = ctx.customers.byName.get(key);

  const openingBalance = parseNumber(row.opening_balance, 'opening_balance', 'opening_balance');
  const creditLimit = parseNumber(row.credit_limit, 'credit_limit', 'credit_limit', { allowNegative: false });
  const isActive = parseBool(row.is_active, undefined);
  const rep = await resolveSalesRep(client, ctx, row.sales_rep_name, row.sales_rep_phone);

  const patch = {
    full_name: name,
    phone: phone || undefined,
    email: textValue(row.email) || undefined,
    address: textValue(row.address) || undefined,
    sales_rep_id: rep?.id ?? undefined,
    credit_limit: creditLimit ?? undefined,
    is_active: isActive,
  };

  if (existing) {
    const oldOpening = Number(existing.opening_balance) || 0;
    const oldBalance = Number(existing.balance) || 0;
    const openingDiff = openingBalance === undefined ? 0 : roundMoney(openingBalance - oldOpening);
    patch.opening_balance = openingBalance === undefined ? undefined : openingBalance;
    patch.balance = openingBalance === undefined ? undefined : roundMoney(oldBalance + openingDiff);
    const changes = buildChanges(existing, patch);
    const updated = await updateRecord(client, 'customers', existing.id, changes);

    if (openingDiff !== 0) {
      const amount = Math.abs(openingDiff);
      const debit = openingDiff > 0 ? amount : 0;
      const credit = openingDiff < 0 ? amount : 0;
      await client.query(
        `INSERT INTO ledger_entries
          (tenant_id, organization_id, account_id, account_type,
           entry_type, reference_id, reference_number,
           debit, credit, description, entry_date, metadata)
         VALUES ($1, $2, $3, 'customer', 'adjustment', NULL, NULL,
                 $4, $5, $6, $7, $8)`,
        [
          ctx.tenantId, ctx.organizationId, existing.id, debit, credit,
          `تصحيح رصيد افتتاحي - ${name}: ${oldOpening.toFixed(2)} → ${openingBalance.toFixed(2)}`,
          new Date().toISOString().split('T')[0],
          JSON.stringify({ source: 'opening_balance_update', importer: 'data_import', old_balance: oldOpening, new_balance: openingBalance, difference: openingDiff }),
        ]
      );
    }

    existing.opening_balance = patch.opening_balance ?? existing.opening_balance;
    existing.balance = patch.balance ?? existing.balance;
    if (phone && existing.phone !== phone) {
      const oldPhone = existing.phone;
      if (oldPhone) ctx.customers.byPhone.delete(normalizeName(oldPhone));
      ctx.customers.byPhone.set(normalizeName(phone), { ...existing, ...changes });
    }
    if (existing.full_name) ctx.customers.byName.set(normalizeName(name), { ...existing, ...changes });
    return { status: updated ? 'updated' : 'skipped' };
  }

  const opening = openingBalance ?? 0;
  const result = await client.query(
    `INSERT INTO customers
       (full_name, phone, email, address, opening_balance, balance, total_purchases,
        sales_rep_id, credit_limit, tenant_id, organization_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $10, $11)
     RETURNING id, full_name, phone, email, address, sales_rep_id, opening_balance, balance, credit_limit, is_active`,
    [name, phone, patch.email || null, patch.address || null, opening, opening, rep?.id || null, creditLimit ?? null, ctx.tenantId, ctx.organizationId, patch.is_active ?? true]
  );
  ctx.customers.byName.set(key, result.rows[0]);
  if (phone) ctx.customers.byPhone.set(normalizeName(phone), result.rows[0]);
  if (opening !== 0) {
    const amount = Math.abs(opening);
    const debit = opening > 0 ? amount : 0;
    const credit = opening < 0 ? amount : 0;
    await client.query(
      `INSERT INTO ledger_entries
        (tenant_id, organization_id, account_id, account_type,
         entry_type, reference_id, reference_number,
         debit, credit, description, entry_date, metadata)
       VALUES ($1, $2, $3, 'customer', 'opening', NULL, NULL,
               $4, $5, $6, $7, $8)`,
      [
        ctx.tenantId, ctx.organizationId, result.rows[0].id, debit, credit,
        `رصيد افتتاحي - ${name}`,
        new Date().toISOString().split('T')[0],
        JSON.stringify({ source: 'opening_balance', importer: 'data_import' }),
      ]
    );
  }
  return { status: 'inserted' };
}

async function importProduct(client, ctx, row) {
  const name = requiredText(row, 'name', 'name');
  const key = normalizeName(name);
  const existing = ctx.products.byName.get(key);
  const category = await resolveCategory(client, ctx, row.category_name);
  const company = await resolveCompany(client, ctx, row.company_name);
  const patch = {
    name,
    category_id: category?.id ?? undefined,
    company_id: company?.id ?? undefined,
  };

  if (existing) {
    const changes = buildChanges(existing, patch);
    const updated = await updateRecord(client, 'products', existing.id, changes);
    Object.assign(existing, changes);
    return { status: updated ? 'updated' : 'skipped' };
  }

  const result = await client.query(
    `INSERT INTO products (name, category_id, company_id, tenant_id, organization_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, category_id, company_id`,
    [name, category?.id || null, company?.id || null, ctx.tenantId, ctx.organizationId]
  );
  ctx.products.byName.set(key, result.rows[0]);
  return { status: 'inserted' };
}

const IMPORTERS = {
  categories: importCategory,
  companies: importCompany,
  suppliers: importSupplier,
  sales_reps: importSalesRep,
  customers: importCustomer,
  products: importProduct,
};

async function importRows(client, def, rows, mode, ctx) {
  const stats = { total_rows: rows.length, inserted: 0, updated: 0, skipped: 0, errors: 0 };
  const errors = [];
  const importer = IMPORTERS[Object.keys(IMPORTERS).find((key) => TYPE_DEFINITIONS[key].table === def.table)];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const savepoint = `import_row_${i}`;
    ctx.rowCreated = [];
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const outcome = await importer(client, ctx, row);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      if (outcome.status === 'inserted') stats.inserted += 1;
      else if (outcome.status === 'updated') stats.updated += 1;
      else stats.skipped += 1;
    } catch (err) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => {});
      await client.query(`RELEASE SAVEPOINT ${savepoint}`).catch(() => {});
      // A row can auto-create a referenced category/company/sales rep before
      // failing validation later. Keep the in-memory maps consistent with the
      // savepoint rollback so following rows do not reuse rolled-back ids.
      for (const ref of ctx.rowCreated || []) {
        if (ref.type === 'categories') {
          if (ctx.categories.byName.delete(ref.key)) ctx.created.categories = Math.max(0, ctx.created.categories - 1);
        } else if (ref.type === 'companies') {
          if (ctx.companies.byName.delete(ref.key)) ctx.created.companies = Math.max(0, ctx.created.companies - 1);
        } else if (ref.type === 'salesReps') {
          const removedName = ctx.salesReps.byName.delete(ref.key);
          if (ref.phoneKey) ctx.salesReps.byPhone.delete(ref.phoneKey);
          if (removedName) ctx.created.salesReps = Math.max(0, ctx.created.salesReps - 1);
        }
      }
      ctx.rowCreated = [];
      const detail = {
        row: row.__row,
        field: err.field || null,
        message: err.message || 'Invalid row',
      };
      errors.push(detail);
      stats.errors = errors.length;
      if (mode === 'strict') {
        errors[errors.length - 1].message = `Row ${row.__row}: ${detail.message}`;
        throw new ImportError('import_failed', 'Strict import validation failed', {
          status: 400,
          errors,
          stats: { ...stats },
        });
      }
      stats.skipped += 1;
    }
  }

  return { stats, errors };
}

async function getImportMeta() {
  return {
    order: ORDER,
    max_rows: MAX_ROWS,
    allowed_extensions: ALLOWED_EXTENSIONS,
    types: ORDER.map((key) => {
      const def = TYPE_DEFINITIONS[key];
      return {
        key,
        table: def.table,
        label: def.label,
        labelAr: def.labelAr,
        required: def.required,
        columns: def.fields.map((field) => ({
          key: field.key,
          label: field.label,
          labelAr: field.labelAr,
          type: field.type,
          required: def.required.includes(field.key),
        })),
        sample: def.sample,
      };
    }),
  };
}

async function listTenants({ search = '', limit = 500 } = {}) {
  const q = String(search || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 500, 1), 1000);
  const result = await servicePool.query(
    `SELECT t.id, t.name, t.email, t.phone, t.subscription_plan,
            t.subscription_status, t.pharmacy_enabled, t.is_active,
            t.organization_id, o.name AS organization_name
       FROM tenants t
       LEFT JOIN organizations o ON o.id = t.organization_id
      WHERE ($1 = '' OR t.name ILIKE $2 OR t.email ILIKE $2 OR t.id::text ILIKE $2)
      ORDER BY t.name ASC
      LIMIT $3`,
    [q, `%${q}%`, safeLimit]
  );
  return result.rows;
}

async function importMasterData({
  tenantId,
  type,
  mode = 'strict',
  buffer,
  fileName,
  userId,
  userEmail,
  ipAddress,
  userAgent,
  dryRun = false,
}) {
  const def = TYPE_DEFINITIONS[type];
  if (!def) throw new ImportError('invalid_type', 'Unsupported import type');
  if (!tenantId) throw new ImportError('tenant_required', 'tenant_id is required');
  if (!['strict', 'skip_invalid'].includes(mode)) {
    throw new ImportError('invalid_mode', 'mode must be strict or skip_invalid');
  }

  const parsed = parseSpreadsheet(buffer, fileName, def);
  const client = await servicePool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    if (userId) await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`data-import:${tenantId}`]);

    const tenantResult = await client.query(
      `SELECT id, name, organization_id, pharmacy_enabled
         FROM tenants WHERE id = $1 LIMIT 1`,
      [tenantId]
    );
    const tenant = tenantResult.rows[0];
    if (!tenant) throw new ImportError('tenant_not_found', 'Tenant was not found', { status: 404 });

    const ctx = await loadContext(client, tenant);
    const result = await importRows(client, def, parsed.rows, mode, ctx);
    if (dryRun) {
      await client.query('ROLLBACK');
      return {
        type,
        tenant: { id: tenant.id, name: tenant.name },
        mode,
        dry_run: true,
        file_name: parsed.fileName,
        stats: result.stats,
        errors: result.errors,
        errors_count: result.errors.length,
        preview: parsed.rows.slice(0, 20).map(({ __row, ...row }) => ({ row: __row, ...row })),
        created_references: ctx.created,
      };
    }

    const metadata = {
      source: 'import',
      type,
      tenant_id: tenant.id,
      total_rows: result.stats.total_rows,
      inserted: result.stats.inserted,
      updated: result.stats.updated,
      skipped: result.stats.skipped,
      errors_count: result.errors.length,
      mode,
      file_name: parsed.fileName,
    };

    await client.query(
      `INSERT INTO audit_log
        (user_id, user_email, tenant_id, action, table_name, old_data, new_data, ip_address, user_agent)
       VALUES ($1, $2, $3, 'import', 'data_import', NULL, $4, $5, $6)`,
      [
        userId || null,
        userEmail || null,
        tenant.id,
        JSON.stringify(metadata),
        ipAddress || null,
        userAgent || null,
      ]
    );

    await client.query('COMMIT');
    return {
      type,
      tenant: { id: tenant.id, name: tenant.name },
      mode,
      dry_run: false,
      file_name: parsed.fileName,
      stats: result.stats,
      errors: result.errors,
      errors_count: result.errors.length,
      audit: metadata,
      created_references: ctx.created,
      preview: parsed.rows.slice(0, 20).map(({ __row, ...row }) => ({ row: __row, ...row })),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  ImportError,
  TYPE_DEFINITIONS,
  ORDER,
  getImportMeta,
  listTenants,
  importMasterData,
  parseSpreadsheet,
  _internal: { normalizeHeader, normalizeName, parseBool, parseNumber },
};
