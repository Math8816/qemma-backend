// Pharmacy drug catalog: search the global Egyptian drug reference and add a
// selected drug to the tenant's products/product_units.
//
// This route does not change any existing Store/Pharmacy list endpoints.

const express = require('express');
const { queryAsUser, withRlsTransaction } = require('../../db-rls');
const { getSettings } = require('../../services/settings/settingsService');
const { generateUniqueBarcode } = require('../../helpers/barcode');
const { requirePermission } = require('../../middleware/permissions');

const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INT_RE = /^\d+$/;

const SORT_COLUMNS = {
  id: 'dc.id',
  name: 'dc.name',
  arabic: 'dc.arabic',
  company: 'dc.company',
  barcode: 'dc.barcode',
  price: 'dc.price',
};

const clampInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

const text = (value) => {
  if (value === undefined || value === null) return '';
  return String(value).trim();
};

const textOrNull = (value) => {
  const valueText = text(value);
  return valueText || null;
};

const numberOrZero = (value, field) => {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    const err = new Error(`${field} must be a non-negative number`);
    err.status = 400;
    err.code = 'invalid_number';
    err.field = field;
    throw err;
  }
  return Math.round(n * 100) / 100;
};

const httpError = (status, code, message, details = null) => {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  err.details = details;
  return err;
};

const sendError = (res, err) => {
  if (err.status) {
    return res.status(err.status).json({
      ok: false,
      error: err.code || 'request_failed',
      message: err.message,
      field: err.field || undefined,
      details: err.details || undefined,
    });
  }
  if (err.code === '23505') {
    return res.status(409).json({ ok: false, error: 'duplicate_data', message: 'The record already exists' });
  }
  console.error('Pharmacy drug catalog error:', err);
  return res.status(500).json({ ok: false, error: 'internal_server_error' });
};

// GET /api/pharmacy/drug-catalog?q=&page=1&limit=20&barcode_valid=&added=&sort=&dir=
router.get('/', requirePermission('products'), async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    if (!tenantId) return res.status(400).json({ ok: false, error: 'tenant_required' });

    const q = text(req.query.q).slice(0, 120);
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const sortKey = String(req.query.sort || 'name').toLowerCase();
    const sortColumn = SORT_COLUMNS[sortKey] || SORT_COLUMNS.name;
    const sortDir = String(req.query.dir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';

    const params = [tenantId];
    const where = [];

    if (q) {
      params.push(`%${q}%`);
      const n = params.length;
      where.push(
        `(dc.name ILIKE $${n} OR dc.arabic ILIKE $${n} OR dc.active ILIKE $${n} OR dc.barcode ILIKE $${n} OR dc.company ILIKE $${n} OR dc.description ILIKE $${n})`
      );
    }

    const barcodeValid = text(req.query.barcode_valid);
    if (barcodeValid === '0' || barcodeValid === '1') {
      params.push(barcodeValid);
      where.push(`dc.barcode_valid = $${params.length}`);
    }

    const added = text(req.query.added);
    if (added === '1' || added === 'true') {
      where.push('ppd.id IS NOT NULL');
    } else if (added === '0' || added === 'false') {
      where.push('ppd.id IS NULL');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const fromSql = `
      FROM public.drug_catalog dc
      LEFT JOIN public.pharmacy_product_details ppd
        ON ppd.catalog_id = dc.id AND ppd.tenant_id = $1
    `;

    const countResult = await queryAsUser(
      user,
      `SELECT COUNT(*)::int AS total ${fromSql} ${whereSql}`,
      params
    );
    const total = countResult.rows[0]?.total || 0;

    const offset = (page - 1) * limit;
    params.push(limit);
    const limitIndex = params.length;
    params.push(offset);
    const offsetIndex = params.length;

    const result = await queryAsUser(
      user,
      `SELECT
         dc.id, dc.name, dc.arabic, dc.active, dc.company, dc.price, dc.oldprice,
         dc.barcode, dc.barcode_valid, dc.slug, dc.units, dc.description, dc.uses,
         ppd.product_id,
         ppd.arabic_name AS saved_arabic_name,
         ppd.english_name AS saved_english_name,
         (ppd.id IS NOT NULL) AS is_added
       ${fromSql}
       ${whereSql}
       ORDER BY ${sortColumn} ${sortDir}, dc.id ASC
       LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );

    return res.json({
      ok: true,
      data: result.rows,
      total,
      page,
      limit,
      sort: sortKey in SORT_COLUMNS ? sortKey : 'name',
      dir: sortDir.toLowerCase(),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// POST /api/pharmacy/drug-catalog/:catalogId/add
router.post('/:catalogId/add', requirePermission('products'), async (req, res) => {
  const catalogId = Number.parseInt(req.params.catalogId, 10);
  if (!Number.isFinite(catalogId) || catalogId <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_catalog_id' });
  }

  try {
    const user = req.user;
    const tenantId = user.tenant_id;
    const organizationId = user.organization_id || null;
    if (!tenantId) return res.status(400).json({ ok: false, error: 'tenant_required' });

    const body = req.body || {};
    const baseCost = numberOrZero(body.cost, 'cost');
    const categoryId = textOrNull(body.category_id);
    if (categoryId && !UUID_RE.test(categoryId)) {
      return res.status(400).json({ ok: false, error: 'invalid_category_id' });
    }

    const result = await withRlsTransaction(user, async (client) => {
      const catalogResult = await client.query(
        `SELECT id, name, arabic, active, company, barcode, barcode_valid, description, uses
           FROM public.drug_catalog
          WHERE id = $1
          LIMIT 1`,
        [catalogId]
      );
      const catalog = catalogResult.rows[0];
      if (!catalog) throw httpError(404, 'catalog_item_not_found', 'Drug catalog item was not found');

      const existingLink = await client.query(
        `SELECT product_id FROM public.pharmacy_product_details
          WHERE tenant_id = $1 AND catalog_id = $2
          LIMIT 1`,
        [tenantId, catalogId]
      );
      if (existingLink.rows.length) {
        throw httpError(
          409,
          'catalog_item_already_added',
          'This catalog item is already linked to a product',
          { product_id: existingLink.rows[0].product_id }
        );
      }

      if (categoryId) {
        const categoryResult = await client.query(
          `SELECT id FROM public.categories
            WHERE id = $1 AND tenant_id = $2
            LIMIT 1`,
          [categoryId, tenantId]
        );
        if (!categoryResult.rows.length) {
          throw httpError(400, 'invalid_category_id', 'Category was not found for this tenant');
        }
      }

      let unitId = textOrNull(body.unit_id);
      if (!unitId) {
        const { settings } = await getSettings('tenant', { tenantId });
        unitId = settings.default_unit_id || null;
      }
      if (!unitId) {
        throw httpError(
          400,
          'base_unit_required',
          'No default base unit is configured for new products'
        );
      }

      const baseUnitResult = await client.query(
        `SELECT id, name, symbol
           FROM public.units
          WHERE id = $1 AND tenant_id = $2 AND is_active = true
          LIMIT 1`,
        [unitId, tenantId]
      );
      const baseUnit = baseUnitResult.rows[0] || null;
      if (!baseUnit) {
        throw httpError(400, 'base_unit_not_found', 'The selected base unit was not found');
      }

      const arabicName = textOrNull(body.arabic_name) || textOrNull(catalog.arabic);
      const englishName = textOrNull(body.english_name) || textOrNull(catalog.name);
      const productName = textOrNull(body.product_name) || arabicName || englishName;
      if (!productName) {
        throw httpError(400, 'product_name_required', 'Arabic or English product name is required');
      }

      const companyName = textOrNull(body.company_name) || textOrNull(catalog.company);
      let companyId = null;
      if (companyName) {
        const companyResult = await client.query(
          `SELECT id FROM public.companies
            WHERE tenant_id = $1 AND lower(trim(name)) = lower(trim($2))
            LIMIT 1`,
          [tenantId, companyName]
        );
        if (companyResult.rows.length) {
          companyId = companyResult.rows[0].id;
        } else {
          const insertedCompany = await client.query(
            `INSERT INTO public.companies (name, tenant_id, organization_id, is_active)
             VALUES ($1, $2, $3, true)
             RETURNING id`,
            [companyName, tenantId, organizationId]
          );
          companyId = insertedCompany.rows[0].id;
        }
      }

      const validBarcode =
        String(catalog.barcode_valid || '') === '1' && textOrNull(catalog.barcode)
          ? text(catalog.barcode)
          : null;

      if (validBarcode) {
        const barcodeResult = await client.query(
          `SELECT product_id FROM public.product_units
            WHERE tenant_id = $1 AND barcode = $2
            LIMIT 1`,
          [tenantId, validBarcode]
        );
        if (barcodeResult.rows.length) {
          throw httpError(
            409,
            'barcode_already_used',
            'This barcode is already used by another product unit',
            { product_id: barcodeResult.rows[0].product_id }
          );
        }
      }

      const productsResult = await client.query(
        `INSERT INTO public.products
           (name, category_id, company_id, tenant_id, organization_id, weighted_avg_cost)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, category_id, company_id`,
        [productName, categoryId, companyId, tenantId, organizationId, baseCost]
      );
      const product = productsResult.rows[0];

      const detailsResult = await client.query(
        `INSERT INTO public.pharmacy_product_details
           (tenant_id, organization_id, product_id, catalog_id, arabic_name, english_name, catalog_class, uses, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
         RETURNING id, product_id, catalog_id, arabic_name, english_name, catalog_class, uses, is_active`,
        [
          tenantId,
          organizationId,
          product.id,
          catalog.id,
          arabicName,
          englishName,
          textOrNull(catalog.description),
          textOrNull(catalog.uses),
        ]
      );

      const ingredients = [...new Set(
        text(catalog.active)
          .split('+')
          .map((part) => part.trim())
          .filter(Boolean)
      )];
      for (let index = 0; index < ingredients.length; index += 1) {
        await client.query(
          `INSERT INTO public.active_ingredients
             (tenant_id, organization_id, product_id, name, strength, sort_order)
           VALUES ($1, $2, $3, $4, NULL, $5)
           ON CONFLICT (product_id, name) DO NOTHING`,
          [tenantId, organizationId, product.id, ingredients[index], index]
        );
      }

      const productUnitBarcode = validBarcode || (await generateUniqueBarcode(client, tenantId));
      const productUnitResult = await client.query(
        `INSERT INTO public.product_units
           (product_id, unit_id, quantity, min_quantity, barcode, cost,
            wholesale_price, retail_price, tenant_id, organization_id, conversion_factor, is_base)
         VALUES ($1, $2, 0, $3, $4, $5, $6, $7, $8, $9, 1, true)
         RETURNING id, product_id, unit_id, barcode, cost, wholesale_price, retail_price, conversion_factor, is_base`,
        [
          product.id,
          baseUnit.id,
          numberOrZero(body.min_quantity, 'min_quantity'),
          productUnitBarcode,
          baseCost,
          numberOrZero(body.wholesale_price, 'wholesale_price'),
          numberOrZero(body.retail_price, 'retail_price'),
          tenantId,
          organizationId,
        ]
      );
      const productUnit = productUnitResult.rows[0];

      return {
        product,
        details: detailsResult.rows[0],
        product_unit: productUnit,
        base_unit: baseUnit,
        ingredients,
        company_id: companyId,
        barcode: validBarcode,
      };
    });

    if (typeof req.audit === 'function') {
      await req.audit({
        action: 'create',
        tableName: 'products',
        recordId: result.product.id,
        newData: {
          ...result.product,
          source: 'drug_catalog',
          catalog_id: catalogId,
          english_name: result.details.english_name,
          arabic_name: result.details.arabic_name,
          product_unit_id: result.product_unit?.id || null,
        },
      });
    }

    return res.status(201).json({
      ok: true,
      data: {
        product: result.product,
        details: result.details,
        product_unit: result.product_unit,
        base_unit: result.base_unit,
        ingredients_count: result.ingredients.length,
        barcode_imported: result.barcode,
      },
    });
  } catch (err) {
    return sendError(res, err);
  }
});

module.exports = router;
