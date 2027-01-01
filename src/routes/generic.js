// ═══════════════════════════════════════════════
//  src/routes/generic.js
//  Generic CRUD — يدعم صيغتي الفلترة
// مباشر:?tenant_id=xxx
// QueryBuilder:?filter[0][op]=eq&filter[0][col]=tenant_id&filter[0][val]=xxx
//
// تعديلات إصلاح الإعدادات:
// admin_settings: كتابة للمطوّر فقط (بدل حظر كامل)
// tenants: استثناء حقل logo فقط لمستأجر المستخدم
// ═══════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { recordMovement } = require('../services/inventorySync');
const {
  getAverageCost,
  setAverageCost,
  syncProductUnitCosts,
} = require('../services/inventoryCosting');
const { lockInventoryTenant } = require('../services/inventoryLock');

const router = express.Router();
router.use(auditMiddleware);

async function reconcileProductUnitCost({
  user,
  tenantId,
  productId,
  unitCost,
  conversionFactor,
  preferSuppliedCost = false,
}) {
  if (!tenantId || !productId) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await lockInventoryTenant(client, tenantId);

    const factor =
      Number(conversionFactor) > 0 ? Number(conversionFactor) : 1;
    const currentAverage = await getAverageCost(client, tenantId, productId);
    if (preferSuppliedCost && Number(unitCost) > 0) {
      await setAverageCost(
        client,
        tenantId,
        productId,
        Number(unitCost) / factor
      );
    } else if (currentAverage > 0) {
      await syncProductUnitCosts(client, tenantId, productId, currentAverage);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Product unit cost sync failed:', err.message);
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════
//  Whitelist — كما في النسخة الحالية (آمن)
// ═══════════════════════════════════════════════
const ALLOWED_TABLES = [
  // ─── تعاريف أساسية ───
  'products',
  'customers',
  'suppliers',
  'categories',
  'companies',
  'regions',
  'units',
  'sales_reps',
  'branches',

  // ─── فواتير ───
  'sales_invoices',
  'sales_invoice_items',
  'purchase_invoices',
  'purchase_invoice_items',
  'returns',
  'return_items',

  // ─── حسابات ───
  'transactions',
  'ledger_entries',
  'accounting_periods',
  'period_closing_log',

  // ═══ جديدة — كانت مفقودة ═══
  'loyalty_transactions',
  'loyalty_points',
  'loyalty_tiers',
  'employee_achievements',
  'employee_activity',
  'expense_entries',
  'operating_expenses',
  'operating_expense_entries',
  'operating_expense_categories',

  // ─── مخزون ───
  'stock',
  'product_units',
  'inventory_log',

  // ─── نظام ───
  'notifications',
  'admin_settings',
  'settings',
  'tenants',
  'organizations',
  'users',
  'trial_signups',
];

// ─── حقول الفلترة المباشرة (للتوافق) ───
const DIRECT_FILTERS = [
  'tenant_id', 'organization_id', 'category_id', 'company_id', 'region_id',
  'unit_id', 'product_id', 'customer_id', 'supplier_id',
  'branch_id', 'sales_rep_id', 'invoice_id', 'return_id',
];

// ─── حقول الفلترة المسموحة عبر filter[i][op] ───
const ALLOWED_FILTER_COLS = new Set([
  ...DIRECT_FILTERS,
  'id', 'user_id', 'account_id', 'period_id',
  'email', 'is_active', 'is_hq', 'status', 'role',
  'entry_type', 'account_type', 'type', 'key',
]);

// ─── حقول الترتيب المسموحة ───
const ALLOWED_SORT_FIELDS = new Set([
  'id', 'name', 'full_name', 'created_at', 'updated_at',
  'email', 'balance', 'date', 'entry_date', 'total', 'quantity',
]);

// ─── Helper: التحقق من الجدول ───
function isTableAllowed(table) {
  return ALLOWED_TABLES.includes(table);
}

// ═══════════════════════════════════════════════
// حماية الكتابة عبر /generic
//  - منع الجداول الحساسة
//  - منع أسماء أعمدة غير صالحة (SQL identifier injection)
//  - منع الحقول الحساسة (role / tenant_id / ...)
// ═══════════════════════════════════════════════
const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;

// settings / admin_settings: الكتابة عبر /api/settings فقط (المرحلة 4)
//    القراءة (GET) تبقى مسموحة للتوافق مع Navbar وغيره.
const WRITE_BLOCKED_TABLES = new Set([
  'users',
  'tenants',
  'organizations',
  // 'settings' — مسموح (RLS تحكم النطاق)
  // 'admin_settings' — مسموح للمطوّر فقط (انظر prepareWrite)
  'branches',
  'trial_signups',
]);

const PROTECTED_COLUMNS = new Set([
  'role',
  'is_active',
  'password_hash',
  'plan',
  'subscription_plan',
  'subscription_status',
  'subscription_started_at',
  'subscription_expires_at',
  'owner_id',
  'secret',
  'permissions',
]);

function prepareWrite(user, table, rawRow) {
  if (WRITE_BLOCKED_TABLES.has(table)) {
    return {
      error: {
        status: 403,
        body: {
          ok: false,
          error: 'write_not_allowed',
          message: 'الكتابة على هذا الجدول محمية، استخدم المسار المخصص',
        },
      },
    };
  }

  // إعدادات المنصة: للمطوّر فقط
  if (table === 'admin_settings' && user?.role !== 'developer') {
    return {
      error: {
        status: 403,
        body: {
          ok: false,
          error: 'forbidden_table',
          message: 'إعدادات المنصة متاحة للمطوّر فقط',
        },
      },
    };
  }

  if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
    return {
      error: { status: 400, body: { ok: false, error: 'invalid_row' } },
    };
  }

  const data = {};

  for (const [key, value] of Object.entries(rawRow)) {
    if (!IDENT_RE.test(key)) {
      return {
        error: {
          status: 400,
          body: { ok: false, error: 'invalid_column', message: `اسم عمود غير صالح:${key}` },
        },
      };
    }

    if (PROTECTED_COLUMNS.has(key)) {
      return {
        error: {
          status: 403,
          body: { ok: false, error: 'protected_column', message: `لا يمكن تعديل الحقل:${key}` },
        },
      };
    }

    if (key === 'tenant_id' || key === 'organization_id') {
      const claim = key === 'tenant_id' ? user.tenant_id : user.organization_id;
      if (user.role !== 'developer' && claim && value !== claim) {
        return {
          error: {
            status: 403,
            body: { ok: false, error: 'forbidden_scope', message: 'لا يمكنك الكتابة خارج نطاقك' },
          },
        };
      }
    }

    data[key] = value;
  }

  if (Object.keys(data).length === 0) {
    return {
      error: { status: 400, body: { ok: false, error: 'empty_row' } },
    };
  }

  return { data };
}

// ─── Helper: تحليل الفلاتر ───
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UUID_FILTERS = new Set([...DIRECT_FILTERS, 'id', 'user_id', 'account_id', 'period_id']);

function invalidFilter(field) {
  return {
    error: {
      status: 400,
      body: {
        ok: false,
        error: 'invalid_filter',
        message: `قيمة غير صالحة للفلتر:${field}`,
      },
    },
  };
}

function isBadUuidValue(field, value) {
  if (!UUID_FILTERS.has(field)) return false;
  if (value === undefined || value === null) return true;
  const text = String(value).trim();
  return text === '' || text === 'undefined' || text === 'null' || !UUID_RE.test(text);
}

function parseFilters(query) {
  const where = [];
  const params = [];

  // 1. الفلاتر المباشرة (tenant_id, organization_id, ...)
  let error = null;

  DIRECT_FILTERS.forEach((f) => {
    if (error) return;
    if (query[f]) {
      if (isBadUuidValue(f, query[f])) {
        error = invalidFilter(f);
        return;
      }
      params.push(query[f]);
      where.push(`${f}= $${params.length}`);
    }
  });

  if (error) return error;

  // 2. صيغة filter[i][op/col/val] — Express يفكّها ككائنات متداخلة
  const filterObj = query.filter;
  if (filterObj && typeof filterObj === 'object') {
    Object.keys(filterObj).forEach((idx) => {
      const group = filterObj[idx];
      if (!group || typeof group !== 'object') return;

      const { op, col, val } = group;
      if (!col || !ALLOWED_FILTER_COLS.has(col)) return;

      let parsed = val;
      try { parsed = JSON.parse(val); } catch { /* keep string */ }

      // تحقق من قيم UUID قبل إرسالها إلى SQL
      if (UUID_FILTERS.has(col) && op !== 'is' && op !== 'not.is') {
        const values =
          (op === 'in' || op === 'not.in') && Array.isArray(parsed) ? parsed : [parsed];
        if (values.length === 0 || values.some((v) => isBadUuidValue(col, v))) {
          error = invalidFilter(col);
          return;
        }
      }

      switch (op) {
        case 'eq':
          params.push(parsed);
          where.push(`${col}= $${params.length}`);
          break;
        case 'neq':
          params.push(parsed);
          where.push(`${col}!= $${params.length}`);
          break;
        case 'gt':
          params.push(parsed);
          where.push(`${col}> $${params.length}`);
          break;
        case 'gte':
          params.push(parsed);
          where.push(`${col}>= $${params.length}`);
          break;
        case 'lt':
          params.push(parsed);
          where.push(`${col}< $${params.length}`);
          break;
        case 'lte':
          params.push(parsed);
          where.push(`${col}<= $${params.length}`);
          break;
        case 'in':
          if (Array.isArray(parsed) && parsed.length > 0) {
            const ph = parsed.map((v) => {
              params.push(v);
              return `$${params.length}`;
            });
            where.push(`${col} IN (${ph.join(',')})`);
          }
          break;
        case 'is':
          if (parsed === null) where.push(`${col} IS NULL`);
          else if (parsed === true) where.push(`${col}= true`);
          else if (parsed === false) where.push(`${col}= false`);
          break;
        case 'not.eq':
          params.push(parsed);
          where.push(`${col}!= $${params.length}`);
          break;
        case 'not.in':
          if (Array.isArray(parsed) && parsed.length > 0) {
            const ph = parsed.map((v) => {
              params.push(v);
              return `$${params.length}`;
            });
            where.push(`${col} NOT IN (${ph.join(',')})`);
          }
          break;
        case 'not.is':
          if (parsed === null) where.push(`${col} IS NOT NULL`);
          break;
      }
    });
  }

  if (error) return error;

  return { where, params };
}

// ─── Helper: تحليل الترتيب (صيغتان) ───
function parseOrder(query) {
  // صيغة QueryBuilder: order=col.desc
  if (query.order && typeof query.order === 'string' && query.order.includes('.')) {
    const [col, dir] = query.order.split('.');
    if (ALLOWED_SORT_FIELDS.has(col)) {
      return {
        col,
        dir: dir?.toLowerCase() === 'desc' ? 'DESC' : 'ASC',
      };
    }
  }

  // الصيغة القديمة: sort=col&order=asc/desc
  const sortField = query.sort || 'created_at';
  const sortOrder = String(query.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  return {
    col: ALLOWED_SORT_FIELDS.has(sortField) ? sortField : 'created_at',
    dir: sortOrder,
  };
}

// ═══════════════════════════════════════════════
//  GET /api/generic/:table
// ═══════════════════════════════════════════════
router.get('/:table', optionalAuth, async (req, res) => {
  try {
    const { table } = req.params;
    if (!isTableAllowed(table)) {
      return res.status(403).json({ ok: false, error: 'Table not allowed' });
    }

    const user = req.user || { sub: null };

    // ─── Pagination ───
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
    const offset = (page - 1) * limit;

    // ─── Search ───
    const search = req.query.search ? String(req.query.search).trim() : null;

    // ─── Filters ───
    // ─── Filters ───
    const parsedFilters = parseFilters(req.query);
    if (parsedFilters.error) {
      return res
        .status(parsedFilters.error.status)
        .json(parsedFilters.error.body);
    }
    const { where, params } = parsedFilters;

    // ─── Search ───
    if (search) {
      const SEARCHABLE_FIELDS = {
        products: ['name'],
        customers: ['full_name', 'phone', 'email'],
        suppliers: ['name', 'phone', 'email'],
        categories: ['name'],
        companies: ['name', 'email'],
        regions: ['name', 'code', 'description'],
        units: ['name', 'symbol'],
        sales_reps: ['full_name', 'phone', 'email'],
        branches: ['name', 'code'],
        sales_invoices: ['invoice_number', 'customer_name'],
        purchase_invoices: ['invoice_number', 'supplier_name'],
        returns: ['return_number', 'customer_name', 'supplier_name'],
        notifications: ['title', 'message'],
        settings: ['key', 'value'],
        transactions: ['account_name', 'notes'],
        loyalty_tiers: ['name'],
      };

      const searchFields = SEARCHABLE_FIELDS[table] || ['name'];
      const conditions = searchFields.map((f) => {
        params.push(`%${search}%`);
        return `${f}ILIKE $${params.length}`;
      });
      where.push(`(${conditions.join(' OR ')})`);
    }

    const whereClause = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';

    // ─── Order ───
    const { col: sortCol, dir: sortDir } = parseOrder(req.query);

    // ─── Count ───
    const countRes = await queryAsUser(
      user,
      `SELECT COUNT(*)::int AS total FROM ${table}${whereClause}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    // ─── Data ───
    const dataParams = [...params, limit, offset];
    const dataRes = await queryAsUser(
      user,
      `SELECT * FROM ${table}
${whereClause}
 ORDER BY ${sortCol} ${sortDir}
 LIMIT $${dataParams.length - 1}
 OFFSET $${dataParams.length}`,
      dataParams
    );

    res.json({
      ok: true,
      table,
      count: dataRes.rows.length,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
      filters: {
        search,
        sort: sortCol,
        order: sortDir.toLowerCase(),
      },
      data: dataRes.rows,
    });
  } catch (err) {
    console.error(`GET /generic/${req.params.table} error:`, err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/generic/:table/:id
// ═══════════════════════════════════════════════
router.get('/:table/:id', optionalAuth, async (req, res) => {
  try {
    const { table, id } = req.params;
    if (!isTableAllowed(table)) {
      return res.status(403).json({ ok: false, error: 'Table not allowed' });
    }

    const user = req.user || { sub: null };
    const result = await queryAsUser(
      user,
      `SELECT * FROM ${table} WHERE id = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Record not found' });
    }

    res.json({ ok: true, table, data: result.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  POST /api/generic/:table
// يدعم كائن واحد أو مصفوفة (لـ QueryBuilder.insert)
// ═══════════════════════════════════════════════
router.post('/:table', optionalAuth, async (req, res) => {
  try {
    const { table } = req.params;
    if (!isTableAllowed(table)) {
      return res.status(403).json({ ok: false, error: 'Table not allowed' });
    }

    const user = req.user;
    if (!user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    // يقبل مصفوفة أو كائن
    const rows = Array.isArray(req.body) ? req.body : [req.body];

    if (rows.length === 0) {
      return res.status(400).json({ ok: false, error: 'No data provided' });
    }

    if (rows.length > 500) {
      return res.status(413).json({ ok: false, error: 'too_many_rows' });
    }

    const inserted = [];
    for (const rawRow of rows) {
      const prepared = prepareWrite(user, table, rawRow);
      if (prepared.error) {
        return res.status(prepared.error.status).json(prepared.error.body);
      }

      const data = prepared.data;
      if (user.tenant_id && !data.tenant_id) data.tenant_id = user.tenant_id;
      if (user.organization_id && !data.organization_id) {
        data.organization_id = user.organization_id;
      }

      const fields = Object.keys(data);
      if (fields.length === 0) {
        return res.status(400).json({ ok: false, error: 'Empty row' });
      }

      const values = Object.values(data);
      const placeholders = fields.map((_, i) => `$${i + 1}`).join(', ');

      const result = await queryAsUser(
        user,
        `INSERT INTO ${table}(${fields.join(', ')})
 VALUES (${placeholders})
 RETURNING *`,
        values
      );
      inserted.push(result.rows[0]);
    }

    await req.audit({
      action: 'create',
      tableName: table,
      recordId: inserted[0]?.id,
      newData: inserted,
    });

    // Auto-sync: product_units → inventory_log + stock (عبر recordMovement حتى تُحوَّل الوحدة إلى الأساس)
    if (table === 'product_units') {
      for (const row of inserted) {
        await reconcileProductUnitCost({
          user,
          tenantId: row.tenant_id || user.tenant_id,
          productId: row.product_id,
          unitCost: row.cost,
          conversionFactor: row.conversion_factor,
          preferSuppliedCost: Number(row.cost) > 0,
        });
      }

      for (const row of inserted) {
        const qty = Number(row.quantity) || 0;
        if (qty <= 0) continue;

        const tenantId = row.tenant_id || user.tenant_id;
        if (!tenantId) continue;

        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.user_id', $1, true)`, [user.sub]);
          await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

          // 1 جلب اسم المنتج
          const pRes = await client.query(
            `SELECT name FROM products WHERE id = $1`,
            [row.product_id]
          );
          const productName = pRes.rows[0]?.name || null;

          // 2 جلب اسم الوحدة
          const uRes = await client.query(
            `SELECT name FROM units WHERE id = $1`,
            [row.unit_id]
          );
          const unitName = uRes.rows[0]?.name || null;
          const costRes = await client.query(
            `SELECT COALESCE(weighted_avg_cost, 0)::numeric AS cost
               FROM products
              WHERE id = $1 AND tenant_id = $2`,
            [row.product_id, tenantId]
          );
          const averageCost = Number(costRes.rows[0]?.cost) || 0;
          const openingFactor =
            Number(row.conversion_factor) > 0
              ? Number(row.conversion_factor)
              : 1;

          // 3 تسجيل رصيد افتتاحي مع التحويل الصحيح إلى وحدة الأساس
          await recordMovement(client, {
            tenantId,
            organizationId: row.organization_id || user.organization_id || null,
            productId: row.product_id,
            productName,
            unitId: row.unit_id,
            unitName,
            changeAmount: qty,
            entryType: 'opening',
            reason: 'رصيد افتتاحي',
            unitCost: averageCost * openingFactor,
            baseUnitCost: averageCost,
            createdBy: user.sub,
            createdByName: user.email,
          });

          // 4 ضمان وجود صف stock لكل وحدات المنتج وبقيمها المشتقة الجديدة
          await client.query(
            `INSERT INTO stock
 (tenant_id, organization_id, product_id, unit_id, quantity, min_quantity)
 SELECT pu.tenant_id, pu.organization_id, pu.product_id, pu.unit_id,
 pu.quantity, COALESCE(pu.min_quantity, 0)
 FROM product_units pu
 WHERE pu.tenant_id = $1 AND pu.product_id = $2
 ON CONFLICT (tenant_id, product_id, unit_id)
 DO UPDATE SET
 quantity = EXCLUDED.quantity,
 min_quantity = EXCLUDED.min_quantity,
 updated_at = NOW()`,
            [tenantId, row.product_id]
          );

          await client.query('COMMIT');
          console.log(` Auto-sync product_unit stock: ${row.product_id}`);
        } catch (syncErr) {
          await client.query('ROLLBACK');
          console.error('Auto-sync failed (non-fatal):', syncErr.message);
        } finally {
          client.release();
        }
      }
    }

    // إذا كان المُدخل كائنًا، أعِد كائنًا
    const responseData = Array.isArray(req.body) ? inserted : inserted[0];
    res.status(201).json({ ok: true, table, data: responseData });
  } catch (err) {
    console.error(`POST /generic/${req.params.table} error:`, err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/generic/:table/:id
// ═══════════════════════════════════════════════
router.put('/:table/:id', optionalAuth, async (req, res) => {
  try {
    const { table, id } = req.params;
    if (!isTableAllowed(table)) {
      return res.status(403).json({ ok: false, error: 'Table not allowed' });
    }

    const user = req.user;
    if (!user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    // استثناء: شعار المتجر فقط (الصلاحية النهائية داخل set_tenant_logo)
    if (table === 'tenants') {
      const bodyKeys = Object.keys(req.body || {});
      const logoOnly = bodyKeys.length > 0 && bodyKeys.every((k) => k === 'logo');

      if (!logoOnly) {
        return res.status(403).json({
          ok: false,
          error: 'forbidden_scope',
          message: 'يمكن تعديل حقل الشعار فقط',
        });
      }

      const logo = req.body.logo == null ? null : String(req.body.logo).slice(0, 2048);

      const changed = await queryAsUser(
        user,
        `SELECT public.set_tenant_logo($1, $2) AS ok`,
        [id, logo]
      );

      if (!changed.rows[0]?.ok) {
        return res.status(403).json({
          ok: false,
          error: 'forbidden_scope',
          message: 'يمكن تعديل الشعار فقط لمحلك أو محلات منظمتك',
        });
      }

      const result = await queryAsUser(
        user,
        `SELECT * FROM tenants WHERE id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ ok: false, error: 'tenant_not_found' });
      }

      await req.audit({
        action: 'update-logo',
        tableName: 'tenants',
        recordId: id,
        newData: { logo },
      });

      return res.json({ ok: true, table, data: result.rows[0] });
    }

    const prepared = prepareWrite(user, table, req.body || {});
    if (prepared.error) {
      return res.status(prepared.error.status).json(prepared.error.body);
    }

    const data = prepared.data;
    delete data.id;
    delete data.created_at;
    delete data.updated_at;

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ ok: false, error: 'No valid fields provided' });
    }

    let previousUnit = null;
    if (table === 'product_units') {
      const previous = await queryAsUser(
        user,
        'SELECT * FROM product_units WHERE id = $1',
        [id]
      );
      previousUnit = previous.rows[0] || null;
    }

    const fields = Object.keys(data);
    const values = Object.values(data);
    const setClause = fields.map((f, i) => `${f}= $${i + 1}`).join(', ');

    values.push(id);

    const result = await queryAsUser(
      user,
      `UPDATE ${table}
 SET ${setClause}
 WHERE id = $${values.length}
 RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Record not found' });
    }

    await req.audit({
      action: 'update',
      tableName: table,
      recordId: id,
      newData: result.rows[0],
    });

    if (table === 'product_units') {
      const updated = result.rows[0];
      const costProvided = Object.prototype.hasOwnProperty.call(data, 'cost');
      const costChanged =
        costProvided &&
        Number(updated.cost) !== Number(previousUnit?.cost || 0);

      await reconcileProductUnitCost({
        user,
        tenantId: updated.tenant_id || user.tenant_id,
        productId: updated.product_id,
        unitCost: updated.cost,
        conversionFactor: updated.conversion_factor,
        preferSuppliedCost: costChanged && Number(updated.cost) > 0,
      });

      const refreshed = await queryAsUser(
        user,
        'SELECT * FROM product_units WHERE id = $1',
        [id]
      );
      if (refreshed.rows[0]) result.rows[0] = refreshed.rows[0];
    }

    res.json({ ok: true, table, data: result.rows[0] });
  } catch (err) {
    console.error(`PUT /generic/${req.params.table} error:`, err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/generic/:table/:id
// ═══════════════════════════════════════════════
router.delete('/:table/:id', optionalAuth, async (req, res) => {
  try {
    const { table, id } = req.params;
    if (!isTableAllowed(table)) {
      return res.status(403).json({ ok: false, error: 'Table not allowed' });
    }

    const user = req.user;
    if (!user?.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    if (WRITE_BLOCKED_TABLES.has(table)) {
      return res.status(403).json({ ok: false, error: 'write_not_allowed' });
    }

    // إعدادات المنصة: الحذف للمطوّر فقط
    if (table === 'admin_settings' && user.role !== 'developer') {
      return res.status(403).json({ ok: false, error: 'forbidden_table' });
    }

    const result = await queryAsUser(
      user,
      `DELETE FROM ${table} WHERE id = $1 RETURNING *`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Record not found' });
    }

    await req.audit({
      action: 'delete',
      tableName: table,
      recordId: id,
      oldData: result.rows[0],
    });

    res.json({ ok: true, table, deleted: result.rows[0] });
  } catch (err) {
    console.error(`DELETE /generic/${req.params.table} error:`, err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/generic
// ═══════════════════════════════════════════════
router.get('/', (_req, res) => {
  res.json({
    ok: true,
    allowed_tables: ALLOWED_TABLES,
    count: ALLOWED_TABLES.length,
  });
});

module.exports = router;
