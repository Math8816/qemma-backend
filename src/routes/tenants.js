// ═══════════════════════════════════════════════
//  src/routes/tenants.js
//  بيانات المحلات — قراءة آمنة + تعديل محدود
//
//  🔧 إضافة: PUT /api/tenants/rls/:id
//  ✅ tenants.name = المصدر الرسمي لاسم المتجر
//  ✅ store_admin / store_manager يعدّلون محّلهم فقط
//  ✅ المطوّر يعدّل أي محل
//  ✅ الحقول المسموحة: name, phone, address, email
// ═══════════════════════════════════════════════

const express = require('express');
const pool = require('../db');
const { queryAsUser } = require('../db-rls');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const servicePool = require('../db-service');
const { ensureDefaultTreasury } = require('../services/treasuryDefaults');
const {
  setTenantCountry,
  tenantHasBusinessData,
  resolveOrganizationCurrency,
  resolveTenantCurrency,
  resolvePlatformCurrency,
} = require('../services/currency/currencyService');
const { normalizeCountry } = require('../services/currency/countries');

const router = express.Router();
router.use(auditMiddleware);

// الحقول التي يسمح بتعديلها من شاشة الإعدادات
const TENANT_EDITABLE_FIELDS = ['name', 'phone', 'address', 'email', 'logo'];
const TENANT_EDIT_ROLES = ['store_admin', 'store_manager'];

// ═══════════════════════════════════════════════
//  ⚠️ مهم: /rls/list يجب أن يأتي قبل /rls/:id
// ═══════════════════════════════════════════════

// ═══════════════════════════════════════════════
//  GET /api/tenants/rls/list — قائمة كل tenants
//  ✅ يدعم فلترة ids (مفصولة بفاصلة)
//  ✅ يستخدم pool مباشرة (للمطور — بدون RLS)
// ═══════════════════════════════════════════════
router.get('/rls/list', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const { ids } = req.query;

    let query = `
      SELECT 
        id, name, email, phone, address, is_active,
        pharmacy_enabled,
        subscription_plan, subscription_status, organization_id, created_at,
        COALESCE(
          (SELECT value FROM settings
            WHERE tenant_id = tenants.id AND key = 'country'
            LIMIT 1),
          CASE (SELECT value FROM settings
                 WHERE tenant_id = tenants.id AND key = 'currency'
                 LIMIT 1)
            WHEN 'EGP' THEN 'EG'
            WHEN 'OMR' THEN 'OM'
            ELSE ''
          END
        ) AS country,
        COALESCE((
          SELECT value FROM settings
           WHERE tenant_id = tenants.id AND key = 'currency'
           LIMIT 1
        ), '') AS currency
      FROM tenants
      WHERE 1=1
    `;
    const params = [];

    if (ids) {
      const idList = ids.split(',').filter(Boolean);
      if (idList.length > 0) {
        params.push(idList);
        query += ` AND id = ANY($${params.length}::uuid[])`;
      }
    }

    query += ` ORDER BY name LIMIT 200`;

    // ✅ pool مباشرة (بدون RLS) — للمطور
    const result = await pool.query(query, params);

    res.json({
      ok: true,
      count: result.rows.length,
      data: result.rows,
    });
  } catch (err) {
    console.error('GET /tenants/rls/list error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  GET /api/tenants/rls/:id — tenant واحد (آمن)
//  ⚠️ يجب أن يأتي AFTER /rls/list
// ═══════════════════════════════════════════════
router.get('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    // حماية: لا يرى إلا tenant نفسه (إلا المطور)
    if (user.role !== 'developer' && user.tenant_id !== req.params.id) {
      return res.status(403).json({ ok: false, error: 'Access denied' });
    }

    const result = await queryAsUser(
      user,
      `SELECT 
         id, name, email, phone, address, logo,
         is_active, pharmacy_enabled, subscription_plan, subscription_status,
         subscription_started_at, subscription_expires_at,
         organization_id, created_at, updated_at,
         COALESCE(
           (SELECT value FROM settings
             WHERE tenant_id = tenants.id AND key = 'country'
             LIMIT 1),
           CASE (SELECT value FROM settings
                  WHERE tenant_id = tenants.id AND key = 'currency'
                  LIMIT 1)
             WHEN 'EGP' THEN 'EG'
             WHEN 'OMR' THEN 'OM'
             ELSE ''
           END
         ) AS country,
         COALESCE((
           SELECT value FROM settings
            WHERE tenant_id = tenants.id AND key = 'currency'
            LIMIT 1
         ), '') AS currency
       FROM tenants
       WHERE id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Tenant not found' });
    }

    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error('GET /tenants/rls/:id error:', err.message);
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  PUT /api/tenants/rls/:id — تعديل بيانات المحل
//  body: { name?, phone?, address?, email? }
//  ✅ tenants.name = المصدر الرسمي لاسم المتجر
// ═══════════════════════════════════════════════
// ═══════════════════════════════════════════════
//  POST /api/tenants/rls — إنشاء متجر (المطوّر فقط)
//  + خزينة افتراضية داخل نفس المعاملة
//  ⚠️ اتصال privileged لأن سياسة treasury_accounts تمنع
//     الإنشاء للمطوّر (tenant_id = user_tenant_id()).
// ═══════════════════════════════════════════════
router.post('/rls', optionalAuth, async (req, res) => {
  const user = req.user;
  if (!user || !user.sub) {
    return res.status(401).json({ ok: false, error: 'Authentication required' });
  }
  if (!['developer', 'dev_assistant'].includes(user.role)) {
    return res.status(403).json({ ok: false, error: 'forbidden_scope' });
  }

  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = body.email ? String(body.email).trim().toLowerCase() : null;

  // مساعد المطوّر: إنشاء باقة تجريبية فقط، بلا ربط بمؤسسة
  if (user.role === 'dev_assistant') {
    body.organization_id = null;
    body.subscription_plan = 'trial';
  }

  if (!name) return res.status(400).json({ ok: false, error: 'name_required' });

  let countryCode = null;
  try {
    const requestedCountry =
      body.country !== undefined && body.country !== null && String(body.country).trim() !== ''
        ? normalizeCountry(body.country)
        : null;

    if (
      body.country !== undefined &&
      body.country !== null &&
      String(body.country).trim() !== '' &&
      !requestedCountry
    ) {
      return res.status(400).json({ ok: false, error: 'invalid_country', message: 'بلد المحل غير صالح' });
    }

    countryCode = requestedCountry;
    if (body.organization_id) {
      const orgCurrency = await resolveOrganizationCurrency(body.organization_id);
      if (requestedCountry && orgCurrency.country && requestedCountry !== orgCurrency.country) {
        return res
          .status(400)
          .json({ ok: false, error: 'country_inherited_from_chain', message: 'بلد الفرع يُورث من السلسلة' });
      }
      countryCode = orgCurrency.country || requestedCountry;
    }

    if (!countryCode) {
      const platformCurrency = await resolvePlatformCurrency();
      countryCode = platformCurrency.country;
    }

    if (!countryCode) {
      return res.status(400).json({ ok: false, error: 'invalid_country', message: 'بلد المحل غير صالح' });
    }
  } catch (err) {
    console.error('POST /tenants/rls country error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }

  const client = await servicePool.connect();
  try {
    await client.query('BEGIN');

    const pharmacyEnabled =
      user.role === 'developer' &&
      body.pharmacy_enabled === true &&
      !body.organization_id;

    const { rows } = await client.query(
      `INSERT INTO tenants
         (name, email, phone, address, is_active, pharmacy_enabled,
          subscription_plan, subscription_status, subscription_started_at, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'active',NOW(),$8)
       RETURNING *`,
      [
        name,
        email,
        body.phone ? String(body.phone).trim() : null,
        body.address ? String(body.address).trim() : null,
        body.is_active !== false,
        pharmacyEnabled,
        body.subscription_plan || 'trial',
        body.organization_id || null,
      ]
    );

    const tenant = rows[0];

    // بلد المحل وعملته — داخل نفس المعاملة
    const countryMeta = await setTenantCountry(client, tenant.id, countryCode);

    // خزينة افتراضية — داخل نفس المعاملة
    await ensureDefaultTreasury(client, tenant.id);

    await client.query('COMMIT');
    res.status(201).json({
      ok: true,
      data: {
        ...tenant,
        country: countryMeta.code,
        currency: countryMeta.currency,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /tenants/rls error:', err.code, err.message);
    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'duplicate_tenant' });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  } finally {
    client.release();
  }
});

router.put('/rls/:id', optionalAuth, async (req, res) => {
  try {
    const user = req.user;
    if (!user || !user.sub) {
      return res.status(401).json({ ok: false, error: 'Authentication required' });
    }

    const isDeveloper = user.role === 'developer';
    const isAssistant = user.role === 'dev_assistant';
    const isPrivileged = isDeveloper || isAssistant;
    const isOwnTenant =
      TENANT_EDIT_ROLES.includes(user.role) &&
      String(user.tenant_id) === String(req.params.id);

    if (!isPrivileged && !isOwnTenant) {
      return res.status(403).json({
        ok: false,
        error: 'forbidden_scope',
        message: 'لا يمكن تعديل بيانات محل آخر',
      });
    }

    const body = req.body || {};

    let countryToApply = null;
    let countryInputProvided = false;

    // بلد المحل: من لوحة الإدارة فقط، ولا يتغير بعد وجود بيانات
    try {
      const existingRes = await servicePool.query(
        `SELECT id, organization_id FROM tenants WHERE id = $1 LIMIT 1`,
        [req.params.id]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ ok: false, error: 'Tenant not found' });
      }

      const existing = existingRes.rows[0];
      const targetOrgId =
        isDeveloper && body.organization_id !== undefined
          ? body.organization_id || null
          : existing.organization_id;
      const organizationChanged =
        (existing.organization_id || null) !== (targetOrgId || null);

      let requestedCountry = null;
      const hasCountryField =
        body.country !== undefined &&
        body.country !== null &&
        String(body.country).trim() !== '';
      countryInputProvided = hasCountryField;

      if (hasCountryField) {
        if (!isPrivileged) {
          return res.status(403).json({ ok: false, error: 'country_admin_only', message: 'بلد المحل يُحدَّد من لوحة الإدارة فقط' });
        }
        requestedCountry = normalizeCountry(body.country);
        if (!requestedCountry) {
          return res.status(400).json({ ok: false, error: 'invalid_country', message: 'بلد المحل غير صالح' });
        }
      }

      if (isPrivileged) {
        const currentCurrency = await resolveTenantCurrency(req.params.id);

        if (targetOrgId) {
          const orgCurrency = await resolveOrganizationCurrency(targetOrgId);
          if (!orgCurrency.country) {
            if (requestedCountry) {
              return res.status(400).json({ ok: false, error: 'chain_country_required', message: 'حدد بلد السلسلة أولًا من لوحة الإدارة' });
            }
          } else {
            if (requestedCountry && requestedCountry !== orgCurrency.country) {
              return res
                .status(400)
                .json({ ok: false, error: 'country_inherited_from_chain', message: 'بلد الفرع يُورث من السلسلة' });
            }

            if (organizationChanged && currentCurrency.country !== orgCurrency.country) {
              if (await tenantHasBusinessData(servicePool, req.params.id)) {
                return res.status(409).json({ ok: false, error: 'country_locked_has_data', message: 'لا يمكن تغيير بلد المحل بعد وجود بيانات — أعد تعيين البيانات أولًا' });
              }
              countryToApply = orgCurrency.country;
            }
          }
        } else if (requestedCountry) {
          if (currentCurrency.country !== requestedCountry) {
            if (await tenantHasBusinessData(servicePool, req.params.id)) {
              return res.status(409).json({ ok: false, error: 'country_locked_has_data', message: 'لا يمكن تغيير بلد المحل بعد وجود بيانات — أعد تعيين البيانات أولًا' });
            }
            countryToApply = requestedCountry;
          }
        }
      }
    } catch (err) {
      console.error('PUT /tenants/rls/:id country error:', err.message);
      return res.status(500).json({ ok: false, error: 'internal_server_error' });
    }

    // 🔒 الاسم: المطوّر ومساعده (المالك يعيد التسمية عبر مسار الفرع)
    if (body.name !== undefined && !isPrivileged) {
      return res.status(403).json({
        ok: false,
        error: 'tenant_name_locked',
        message: 'اسم المحل يُعدَّل من لوحة المطوّر أو عبر مسار الفرع للمالك',
      });
    }
    const updates = [];
    const values = [];

    // حقول إضافية (المطوّر ومساعده)
    const pushField = (field, value) => {
      values.push(value);
      updates.push(`${field} = $${values.length}`);
    };

    if (isPrivileged) {
      if (body.is_active !== undefined) {
        pushField('is_active', Boolean(body.is_active));
      }
    }

    // الباقات والربط التنظيمي: المطوّر فقط (تُتجاهل بصمت لمساعد المطوّر)
    if (isDeveloper) {
      if (body.subscription_plan !== undefined) {
        pushField('subscription_plan', body.subscription_plan || null);
      }
      if (body.subscription_status !== undefined) {
        pushField('subscription_status', body.subscription_status || null);
      }
      if (body.subscription_started_at !== undefined) {
        pushField('subscription_started_at', body.subscription_started_at || null);
      }
      if (body.subscription_expires_at !== undefined) {
        pushField('subscription_expires_at', body.subscription_expires_at || null);
      }
      if (body.organization_id !== undefined) {
        pushField('organization_id', body.organization_id || null);
      }
      if (body.pharmacy_enabled !== undefined) {
        const currentOrg = await servicePool.query(
          'SELECT organization_id, pharmacy_enabled FROM tenants WHERE id = $1 LIMIT 1',
          [req.params.id]
        );
        const effectiveOrgId =
          body.organization_id !== undefined
            ? body.organization_id || null
            : currentOrg.rows[0]?.organization_id || null;
        if (effectiveOrgId) {
          return res.status(400).json({
            ok: false,
            error: 'pharmacy_managed_by_organization',
            message: 'تفعيل الصيدلية لهذا الفرع يُدار من السلسلة',
          });
        }
        const nextPharmacyEnabled = body.pharmacy_enabled === true;
        const currentPharmacyEnabled =
          currentOrg.rows[0]?.pharmacy_enabled === true;
        if (
          nextPharmacyEnabled !== currentPharmacyEnabled &&
          (await tenantHasBusinessData(servicePool, req.params.id))
        ) {
          return res.status(409).json({
            ok: false,
            error: 'pharmacy_activation_locked_has_data',
            message: 'لا يمكن تغيير تفعيل الصيدلية للمحل بعد وجود بيانات',
          });
        }
        pushField('pharmacy_enabled', nextPharmacyEnabled);
      }
    }

    for (const field of TENANT_EDITABLE_FIELDS) {
      if (body[field] === undefined) continue;

      const raw = body[field];
      if (raw !== null && typeof raw !== 'string' && typeof raw !== 'number') {
        return res.status(400).json({ ok: false, error: `invalid_${field}` });
      }

      let value = raw === null ? null : String(raw).trim();

      // الاسم لا يجوز أن يكون فارغًا
      if (field === 'name' && (!value || value.length < 2)) {
        return res.status(400).json({
          ok: false,
          error: 'name_required',
          message: 'اسم المتجر مطلوب (حرفان على الأقل)',
        });
      }

      if (value === '') value = null;

      values.push(value);
      updates.push(`${field} = $${values.length}`);
    }

    if (updates.length === 0 && !countryInputProvided) {
      return res.status(400).json({ ok: false, error: 'no_valid_fields' });
    }

    updates.push('updated_at = NOW()');
    values.push(req.params.id);

    const result = await queryAsUser(
      user,
      `UPDATE tenants SET ${updates.join(', ')}
       WHERE id = $${values.length}
       RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Tenant not found' });
    }

    if (countryToApply) {
      await setTenantCountry(servicePool, req.params.id, countryToApply);
    }

    const tenantCurrency = await resolveTenantCurrency(req.params.id);
    const tenantData = {
      ...result.rows[0],
      country: tenantCurrency.country,
      currency: tenantCurrency.currency,
    };

    try {
      if (typeof req.audit === 'function') {
        await req.audit({
          action: 'update',
          tableName: 'tenants',
          recordId: req.params.id,
          newData: tenantData,
        });
      }
    } catch (auditErr) {
      console.warn('⚠️ audit failed (non-fatal):', auditErr.message);
    }

    res.json({ ok: true, data: tenantData });
  } catch (err) {
    console.error('PUT /tenants/rls/:id error:', err.message);
    if (err.code === '42501') {
      return res.status(403).json({
        ok: false,
        error: 'tenant_name_locked',
        message: 'اسم المحل محمي — يُعدَّل من لوحة المطوّر أو مسار الفرع',
      });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// ═══════════════════════════════════════════════
//  DELETE /api/tenants/rls/:id — حذف متجر (المطوّر فقط)
// ═══════════════════════════════════════════════
router.delete('/rls/:id', optionalAuth, async (req, res) => {
  const user = req.user;
  if (!user || !user.sub) {
    return res.status(401).json({ ok: false, error: 'Authentication required' });
  }
  if (user.role !== 'developer') {
    return res.status(403).json({ ok: false, error: 'forbidden_scope' });
  }

  try {
    const force = String(req.query.force || '') === '1' || req.query.force === 'true';

    if (!force) {
      const { rows } = await servicePool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM sales_invoices       WHERE tenant_id = $1) AS invoices,
           (SELECT COUNT(*)::int FROM purchase_invoices    WHERE tenant_id = $1) AS purchases,
           (SELECT COUNT(*)::int FROM treasury_transactions WHERE tenant_id = $1) AS treasury,
           (SELECT COUNT(*)::int FROM customers            WHERE tenant_id = $1) AS customers,
           (SELECT COUNT(*)::int FROM users                WHERE tenant_id = $1) AS employees`,
        [req.params.id]
      );
      const c = rows[0];
      const total = c.invoices + c.purchases + c.treasury + c.customers + c.employees;
      if (total > 0) {
        return res.status(409).json({
          ok: false,
          error: 'tenant_has_dependencies',
          counts: c,
          message: 'المتجر يحتوي بيانات — استخدم ?force=1 للحذف الكامل',
        });
      }
    }

    const client = await servicePool.connect();
    try {
      await client.query('BEGIN');

      const tenantRes = await client.query(
        'SELECT id, email, name, phone FROM tenants WHERE id = $1',
        [req.params.id]
      );
      if (!tenantRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ ok: false, error: 'Tenant not found' });
      }

      const tenant = tenantRes.rows[0];
      const tenantEmail = String(tenant.email || '').trim().toLowerCase();
      const tenantName = String(tenant.name || '').trim().toLowerCase();
      const tenantPhone = String(tenant.phone || '').replace(/\D/g, '');

      // 1) التقاط trial_signups وصفوف users المرآة المحتملة قبل الحذف.
      // نطابق أيضًا عبر بريد المستخدمين المرتبطين بالمحل وبالاسم/الهاتف
      // لمعالجة السجلات التجريبية القديمة التي قد يكون tenant_id فيها فارغًا.
      const trialRows = await client.query(
        `SELECT DISTINCT t.id, t.email
           FROM trial_signups t
          WHERE t.tenant_id = $1
             OR ($2 <> '' AND lower(trim(t.email)) = $2)
             OR EXISTS (
                  SELECT 1
                    FROM users u
                   WHERE u.tenant_id = $1
                     AND lower(trim(u.email)) = lower(trim(t.email))
                )
             OR (
                  t.tenant_id IS NULL
                  AND $3 <> ''
                  AND lower(trim(coalesce(t.tenant_name, ''))) = $3
                  AND $4 <> ''
                  AND regexp_replace(coalesce(t.phone, ''), '[^0-9]', '', 'g') = $4
                )`,
        [req.params.id, tenantEmail, tenantName, tenantPhone]
      );
      const trialIds = [...new Set(trialRows.rows.map((r) => r.id))];
      const trialEmails = [
        ...new Set(
          trialRows.rows
            .map((r) => String(r.email || '').trim().toLowerCase())
            .filter(Boolean)
        ),
      ];

      // 1a) التقط موظفي المحل + صفوف trial_store_admin المرتبطة قبل حذف المتجر
      const { rows: staff } = await client.query(
        `SELECT id FROM users
          WHERE role <> 'developer'
            AND (
              tenant_id = $1
              OR id = ANY($2::uuid[])
              OR (
                role = 'trial_store_admin'
                AND (
                  lower(trim(email)) = ANY($3::text[])
                  OR ($4 <> '' AND lower(trim(email)) = $4)
                )
              )
            )`,
        [req.params.id, trialIds, trialEmails, tenantEmail]
      );
      const staffIds = staff.map((s) => s.id);

      // 1b) المستخدم التجريبي — قبل المتجر (FK = SET NULL)
      await client.query(
        `DELETE FROM trial_signups
          WHERE tenant_id = $1
             OR ($2 <> '' AND lower(trim(email)) = $2)
             OR lower(trim(email)) = ANY($3::text[])`,
        [req.params.id, tenantEmail, trialEmails]
      );

      // 1c) إحصاءات صفحات المتجر — ليست مرتبطة بـ FK
      await client.query('DELETE FROM analytics_visits WHERE tenant_id = $1', [
        req.params.id,
      ]);

      // 2) المتجر — CASCADE لكل بياناته (فواتير/خزينة/مخزون/ورديات…)
      const { rows } = await client.query(
        'DELETE FROM tenants WHERE id = $1 RETURNING id',
        [req.params.id]
      );

      if (!rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ ok: false, error: 'Tenant not found' });
      }

      // 3) الموظفون + صف المرآة + جلساتهم ورموز إعادة التعيين
      if (staffIds.length > 0) {
        await client.query(
          `DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`,
          [staffIds]
        );
        await client.query(
          `DELETE FROM password_resets WHERE user_id = ANY($1::uuid[])`,
          [staffIds]
        );
        await client.query(
          `DELETE FROM users WHERE id = ANY($1::uuid[])`,
          [staffIds]
        );
      }

      const remaining = await client.query(
        `SELECT
           (SELECT COUNT(*)::int FROM trial_signups
             WHERE tenant_id = $1
                OR ($2 <> '' AND lower(trim(email)) = $2)
                OR lower(trim(email)) = ANY($3::text[])) AS trials,
           (SELECT COUNT(*)::int FROM users WHERE id = ANY($4::uuid[])) AS users`,
        [req.params.id, tenantEmail, trialEmails, staffIds]
      );
      if (remaining.rows[0].trials !== 0 || remaining.rows[0].users !== 0) {
        throw new Error('tenant_delete_verification_failed');
      }

      await client.query('COMMIT');
      res.json({ ok: true, id: rows[0].id, deletedUsers: staff.length });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('DELETE /tenants/rls/:id error:', err.code, err.message);
    if (err.code === '23503') {
      return res.status(409).json({ ok: false, error: 'tenant_has_dependencies' });
    }
    res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

module.exports = router;
