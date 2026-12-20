// Trial demo data — cleanup + seed.
// Chosen by the trial store currency: EGP → Egypt, AED → UAE, OMR → Oman.

const crypto = require('crypto');
const { resolveTenantCurrency } = require('./currency/currencyService');
const { countryByCurrency } = require('./currency/countries');
const { computeTotals, money } = require('../utils/money');
const { runWithCurrency } = require('../utils/currencyContext');
const { recordMovement } = require('./inventorySync');
const { postTreasuryEntry } = require('./treasuryPosting');
const { ensureDefaultTreasury } = require('./treasuryDefaults');
const { TENANT_TABLES } = require('./backup/backupService');

const DATASETS = {
  EGP: require('./trialDemo/egypt'),
  AED: require('./trialDemo/uae'),
  OMR: require('./trialDemo/oman'),
};

// Keep only the trial identity, auth helpers and store settings.
// The trial account is never converted to a paid plan, so the rest is disposable.
const PRESERVED_TABLES = new Set([
  'users',
  'trial_signups',
  'password_resets',
  'email_verifications',
  'settings',
  'analytics_visits',
]);
const CLEAR_TABLES = [...TENANT_TABLES].reverse().filter((table) => !PRESERVED_TABLES.has(table));

const CATEGORY_COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];

const uuid = () => crypto.randomUUID();

function localDate(date = new Date()) {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDate(d);
}

function atNoon(date) {
  return `${date}T12:00:00Z`;
}

function asMoney(value) {
  return money(Number(value) || 0);
}

function unsupportedCurrencyError() {
  const err = new Error('بيانات التجربة غير متاحة لعملة المحل الحالية');
  err.statusCode = 400;
  err.code = 'demo_currency_unsupported';
  return err;
}

async function getTrialDemoDataset(tenantId = null, db = null) {
  const meta = await resolveTenantCurrency(tenantId, db || undefined);
  const currency = String(meta?.currency || 'EGP').toUpperCase();
  const dataset = DATASETS[currency] || null;
  return { supported: Boolean(dataset), dataset, currency, meta };
}

async function getTrialDemoStatus(db, tenantId) {
  const { supported, dataset, currency } = await getTrialDemoDataset(tenantId, db);

  if (!supported) {
    return { supported: false, seeded: false, currency };
  }

  const result = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM products WHERE tenant_id = $1
     ) AS seeded`,
    [tenantId]
  );

  return {
    supported: true,
    seeded: Boolean(result.rows[0]?.seeded),
    currency: dataset.currency,
    country: dataset.country,
  };
}

async function upsertSetting(client, tenantId, key, value) {
  await client.query(
    `INSERT INTO settings (tenant_id, key, value)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [tenantId, key, String(value)]
  );
}

// Delete all disposable tenant business data. Auth/identity/settings stay.
async function clearTrialDemoData(client, tenantId) {
  for (const table of CLEAR_TABLES) {
    try {
      await client.query(`DELETE FROM public.${table} WHERE tenant_id = $1`, [tenantId]);
    } catch (err) {
      if (err.code === '42P01') continue; // table not installed in this database
      throw err;
    }
  }
}

async function insertLedger(client, entry) {
  const result = await client.query(
    `INSERT INTO ledger_entries
      (tenant_id, organization_id, account_id, account_type,
       entry_type, reference_id, reference_number,
       debit, credit, description, entry_date, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING id`,
    [
      entry.tenantId,
      entry.organizationId || null,
      entry.accountId,
      entry.accountType,
      entry.entryType,
      entry.referenceId || null,
      entry.referenceNumber || null,
      asMoney(entry.debit || 0),
      asMoney(entry.credit || 0),
      entry.description || null,
      entry.date,
      JSON.stringify(entry.metadata || {}),
    ]
  );
  return result.rows[0];
}

async function addProductUnit(client, opts) {
  const { tenantId, organizationId, productId, unit, factor, minQuantity, barcode, cost, retail, wholesale } = opts;

  await client.query(
    `INSERT INTO product_units
      (id, product_id, unit_id, quantity, min_quantity, barcode,
       cost, wholesale_price, retail_price, tenant_id, organization_id, conversion_factor)
     VALUES ($1,$2,$3,0,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      uuid(),
      productId,
      unit.id,
      asMoney(minQuantity || 0),
      barcode || null,
      asMoney(cost),
      asMoney(wholesale),
      asMoney(retail),
      tenantId,
      organizationId || null,
      factor,
    ]
  );

  await client.query(
    `INSERT INTO stock
      (id, tenant_id, organization_id, product_id, unit_id, quantity, min_quantity)
     VALUES ($1,$2,$3,$4,$5,0,$6)`,
    [uuid(), tenantId, organizationId || null, productId, unit.id, asMoney(minQuantity || 0)]
  );
}

async function populateTrialDemoData(client, { tenantId, organizationId = null, dataset }) {
  const orgId = organizationId || null;
  const summary = {
    country: dataset.country,
    currency: dataset.currency,
    counts: {},
  };

  // ── Treasury + store settings ────────────────────────────────
  await ensureDefaultTreasury(client, tenantId);
  const treasury = await client.query(
    `SELECT id FROM treasury_accounts
      WHERE tenant_id = $1 AND type = 'cash' AND is_active = true
      ORDER BY created_at ASC
      LIMIT 1`,
    [tenantId]
  );
  const treasuryAccountId = treasury.rows[0]?.id || null;
  if (treasury.rows[0]) {
    await client.query(
      `UPDATE treasury_accounts
          SET opening_balance = $2, current_balance = $2, updated_at = NOW()
        WHERE id = $1 AND tenant_id = $3`,
      [treasury.rows[0].id, asMoney(dataset.capital), tenantId]
    );
  }

  await upsertSetting(client, tenantId, 'currency', dataset.currency);
  await upsertSetting(client, tenantId, 'currency_symbol', dataset.currencySymbol);
  await upsertSetting(client, tenantId, 'tax_rate', dataset.taxRate);
  const storeCountry = countryByCurrency(dataset.currency);
  if (storeCountry) {
    await upsertSetting(client, tenantId, 'country', storeCountry);
  }

  // ── Reference data ───────────────────────────────────────────
  const regionIds = new Map();
  for (const region of dataset.regions) {
    const id = uuid();
    await client.query(
      `INSERT INTO regions (id, name, code, is_active, tenant_id, organization_id)
       VALUES ($1,$2,$3,true,$4,$5)`,
      [id, region.name, region.code || null, tenantId, orgId]
    );
    regionIds.set(region.name, id);
  }

  const categoryIds = new Map();
  const categoryNames = dataset.categories;
  for (let i = 0; i < categoryNames.length; i += 1) {
    const id = uuid();
    await client.query(
      `INSERT INTO categories (id, name, color, is_active, tenant_id, organization_id)
       VALUES ($1,$2,$3,true,$4,$5)`,
      [id, categoryNames[i], CATEGORY_COLORS[i % CATEGORY_COLORS.length], tenantId, orgId]
    );
    categoryIds.set(categoryNames[i], id);
  }

  const companyIds = new Map();
  for (const company of dataset.companies) {
    const id = uuid();
    await client.query(
      `INSERT INTO companies (id, name, is_active, tenant_id, organization_id)
       VALUES ($1,$2,true,$3,$4)`,
      [id, company, tenantId, orgId]
    );
    companyIds.set(company, id);
  }

  const unitIds = new Map();
  for (const unit of dataset.units) {
    const id = uuid();
    await client.query(
      `INSERT INTO units
        (id, name, symbol, type, conversion_factor, is_base, is_active, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8)`,
      [id, unit.name, unit.symbol || unit.name, unit.type || 'count', unit.conversionFactor || 1, Boolean(unit.isBase), tenantId, orgId]
    );
    unitIds.set(unit.name, { ...unit, id });
  }

  const baseUnit = dataset.units.find((u) => u.isBase) || dataset.units[0];
  if (!baseUnit || !unitIds.get(baseUnit.name)) {
    const err = new Error('وحدة الأساس غير موجودة في بيانات التجربة');
    err.statusCode = 500;
    throw err;
  }
  const baseUnitInfo = unitIds.get(baseUnit.name);

  const salesRepIds = new Map();
  for (const rep of dataset.salesReps) {
    const id = uuid();
    await client.query(
      `INSERT INTO sales_reps (id, full_name, phone, email, is_active, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,true,$5,$6)`,
      [id, rep.fullName, rep.phone || null, rep.email || null, tenantId, orgId]
    );
    salesRepIds.set(rep.fullName, id);
  }

  // ── Products, units and opening stock ────────────────────────
  const products = [];
  const openingDate = daysAgo(95);

  for (const product of dataset.products) {
    const productId = uuid();
    const categoryId = categoryIds.get(product.category) || null;
    const companyId = companyIds.get(product.company) || null;

    await client.query(
      `INSERT INTO products (id, name, category_id, company_id, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [productId, product.name, categoryId, companyId, tenantId, orgId]
    );

    const productInfo = {
      ...product,
      id: productId,
      categoryId,
      companyId,
      baseUnitInfo,
      packUnitInfo: null,
    };

    await addProductUnit(client, {
      tenantId,
      organizationId: orgId,
      productId,
      unit: baseUnitInfo,
      factor: 1,
      minQuantity: product.minStock,
      barcode: product.barcode,
      cost: product.cost,
      retail: product.retail,
      wholesale: product.wholesale,
    });

    if (product.packUnit && product.packFactor) {
      const packUnit = unitIds.get(product.packUnit);
      if (packUnit) {
        const factor = Number(product.packFactor) || 1;
        const packCost = asMoney(Number(product.cost) * factor);
        const packRetail = asMoney(Number(product.retail) * factor * 0.96);
        const packWholesale = asMoney(Number(product.wholesale) * factor * 0.96);

        await addProductUnit(client, {
          tenantId,
          organizationId: orgId,
          productId,
          unit: packUnit,
          factor,
          minQuantity: 0,
          barcode: null,
          cost: packCost,
          retail: packRetail,
          wholesale: packWholesale,
        });

        productInfo.packUnitInfo = {
          ...packUnit,
          factor,
          cost: packCost,
          retail: packRetail,
          wholesale: packWholesale,
        };
      }
    }

    products.push(productInfo);
  }

  for (const product of products) {
    await recordMovement(client, {
      tenantId,
      organizationId: orgId,
      productId: product.id,
      productName: product.name,
      unitId: product.baseUnitInfo.id,
      changeAmount: Number(product.stock) || 0,
      entryType: 'opening',
      reason: 'رصيد افتتاحي تجريبي',
      referenceNumber: 'DEMO-OPEN',
      unitCost: asMoney(product.cost),
      createdBy: null,
      createdByName: null,
      date: openingDate,
      allowNegative: false,
    });
  }

  // ── Customers and suppliers ───────────────────────────────────
  const customers = [];
  const supplierRows = [];

  for (const customer of dataset.customers) {
    const id = uuid();
    const regionId = regionIds.get(customer.region) || null;
    const salesRepId = salesRepIds.get(customer.rep) || null;
    const opening = asMoney(customer.openingBalance || 0);

    await client.query(
      `INSERT INTO customers
        (id, full_name, phone, email, address, region_id, sales_rep_id,
         balance, opening_balance, previous_balance, total_purchases, total_paid,
         credit_limit, is_active, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,0,0,$10,true,$11,$12)`,
      [
        id,
        customer.fullName,
        customer.phone || null,
        customer.email || null,
        customer.address || null,
        regionId,
        salesRepId,
        opening,
        opening,
        customer.creditLimit === undefined || customer.creditLimit === null
          ? null
          : asMoney(customer.creditLimit),
        tenantId,
        orgId,
      ]
    );

    if (opening > 0) {
      await insertLedger(client, {
        tenantId,
        organizationId: orgId,
        accountId: id,
        accountType: 'customer',
        entryType: 'opening',
        referenceNumber: 'DEMO-OPEN-BAL',
        debit: opening,
        credit: 0,
        description: 'رصيد افتتاحي تجريبي',
        date: daysAgo(100),
        metadata: { kind: 'opening_balance' },
      });
    }

    customers.push({
      ...customer,
      id,
      regionId,
      salesRepId,
      openingBalance: opening,
    });
  }

  for (const supplier of dataset.suppliers) {
    const id = uuid();
    await client.query(
      `INSERT INTO suppliers
        (id, name, phone, email, address, balance, opening_balance, total_paid,
         is_active, tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,0,0,0,true,$6,$7)`,
      [
        id,
        supplier.name,
        supplier.phone || null,
        supplier.email || null,
        supplier.address || null,
        tenantId,
        orgId,
      ]
    );
    supplierRows.push({ ...supplier, id });
  }

  // The last product is intentionally low-stock and is kept out of the
  // generated invoices so the low-stock indicator always has something to show.
  const tradeableProducts = products.length > 1 ? products.slice(0, -1) : products;

  // ── Purchase invoices ────────────────────────────────────────
  const supplierBalances = new Map(supplierRows.map((s) => [s.id, 0]));
  let purchaseInvoiceCount = 0;

  for (let i = 0; i < (dataset.purchaseInvoiceCount || 0); i += 1) {
    const date = daysAgo(80 - i * 7);
    const supplier = supplierRows[i % supplierRows.length];
    const rawItems = [];

    for (let j = 0; j < 2; j += 1) {
      const product = tradeableProducts[(i * 3 + j * 5 + 1) % tradeableProducts.length];
      rawItems.push({
        product,
        quantity: 8 + ((i + j) % 4) * 4,
        price: product.cost,
        unitId: product.baseUnitInfo.id,
        unitName: product.baseUnitInfo.name,
      });
    }

    const baseTotals = computeTotals(rawItems, {
      taxPercent: dataset.taxRate,
      discountPercent: 0,
      paid: 0,
    });
    const paymentRatio = i % 3 === 0 ? 1 : i % 3 === 1 ? 0.4 : 0;
    const paid = paymentRatio === 1 ? baseTotals.total : paymentRatio === 0 ? 0 : asMoney(baseTotals.total * paymentRatio);
    const totals = computeTotals(rawItems, {
      taxPercent: dataset.taxRate,
      discountPercent: 0,
      paid,
    });

    const invoiceId = uuid();
    const invoiceNumber = `PUR-${1001 + i}`;
    const previousBalance = supplierBalances.get(supplier.id) || 0;

    await client.query(
      `INSERT INTO purchase_invoices
        (id, invoice_number, supplier_id, supplier_name, supplier_phone,
         previous_balance, subtotal, discount, tax, total, paid, remaining,
         discount_percent, tax_percent, status, date, notes,
         tenant_id, organization_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        invoiceId,
        invoiceNumber,
        supplier.id,
        supplier.name,
        supplier.phone || null,
        asMoney(previousBalance),
        totals.subtotal,
        totals.discount,
        totals.tax,
        totals.total,
        totals.paid,
        totals.remaining,
        totals.discount_percent,
        totals.tax_percent,
        totals.remaining > 0 ? 'pending' : 'paid',
        date,
        'فاتورة شراء تجريبية',
        tenantId,
        orgId,
        atNoon(date),
      ]
    );

    for (const item of totals.items) {
      await client.query(
        `INSERT INTO purchase_invoice_items
          (id, invoice_id, product_id, product_name, quantity, cost, discount, total,
           unit_id, unit_name, tenant_id, organization_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          uuid(),
          invoiceId,
          item.product.id,
          item.product.name,
          item.quantity,
          item.price,
          item.discount,
          item.line_total,
          item.unitId,
          item.unitName,
          tenantId,
          orgId,
        ]
      );

      await recordMovement(client, {
        tenantId,
        organizationId: orgId,
        productId: item.product.id,
        productName: item.product.name,
        unitId: item.unitId,
        changeAmount: Number(item.quantity),
        entryType: 'purchase',
        reason: 'فاتورة شراء تجريبية',
        referenceId: invoiceId,
        referenceNumber: invoiceNumber,
        unitCost: asMoney(item.product.cost),
        createdBy: null,
        createdByName: null,
        date,
        allowNegative: false,
      });
    }

    await insertLedger(client, {
      tenantId,
      organizationId: orgId,
      accountId: supplier.id,
      accountType: 'supplier',
      entryType: 'invoice',
      referenceId: invoiceId,
      referenceNumber: invoiceNumber,
      debit: 0,
      credit: totals.total,
      description: `فاتورة شراء ${invoiceNumber}`,
      date,
      metadata: { invoice_number: invoiceNumber },
    });

    if (totals.paid > 0) {
      await insertLedger(client, {
        tenantId,
        organizationId: orgId,
        accountId: supplier.id,
        accountType: 'supplier',
        entryType: 'payment',
        referenceId: invoiceId,
        referenceNumber: invoiceNumber,
        debit: totals.paid,
        credit: 0,
        description: `دفعة فاتورة شراء ${invoiceNumber}`,
        date,
        metadata: { payment_type: 'invoice_payment', invoice_number: invoiceNumber },
      });

      await postTreasuryEntry(client, {
        tenantId,
        userId: null,
        type: 'payment',
        amount: totals.paid,
        method: 'cash',
        partyType: 'supplier',
        partyId: supplier.id,
        partyName: supplier.name,
        reference: invoiceNumber,
        description: `سداد فاتورة شراء ${invoiceNumber}`,
        txnDate: date,
        sourceType: 'purchase_invoice',
        sourceId: invoiceId,
        sourceKey: 'payment',
      });
    }

    supplierBalances.set(supplier.id, previousBalance + totals.remaining);
    purchaseInvoiceCount += 1;
  }

  // ── Sales invoices ───────────────────────────────────────────
  const customerBalances = new Map(customers.map((c) => [c.id, c.openingBalance || 0]));
  const salesSpecs = [];

  // Two invoices sell by pack units (علبة / كرتونة) to demonstrate unit conversion.
  const packSaleUnits = new Map([
    [4, 'علبة'],
    [13, 'كرتونة'],
  ]);

  for (let i = 0; i < (dataset.salesInvoiceCount || 0); i += 1) {
    const date = daysAgo(2 + i * 3);
    const customer = customers[i % customers.length];
    const packUnitName = packSaleUnits.get(i);
    const packProducts = packUnitName
      ? tradeableProducts.filter((p) => p.packUnitInfo?.name === packUnitName)
      : [];

    const itemCount = packUnitName && packProducts.length ? 2 : (i % 3) + 1;
    const rawItems = [];

    for (let j = 0; j < itemCount; j += 1) {
      if (packUnitName && packProducts.length) {
        const product = packProducts[(i + j) % packProducts.length];
        rawItems.push({
          product,
          quantity: 1 + ((i + j) % 2),
          price: product.packUnitInfo.retail,
          unitId: product.packUnitInfo.id,
          unitName: product.packUnitInfo.name,
          pack: true,
        });
      } else {
        const product = tradeableProducts[(i * 3 + j * 7) % tradeableProducts.length];
        rawItems.push({
          product,
          quantity: 1 + ((i + j) % 3),
          price: product.retail,
          unitId: product.baseUnitInfo.id,
          unitName: product.baseUnitInfo.name,
        });
      }
    }

    salesSpecs.push({
      i,
      date,
      customer,
      salesRepId: customer.salesRepId || null,
      rawItems,
      discountPercent: i % 4 === 0 ? 5 : 0,
      paymentRatio: i % 3 === 0 ? 1 : i % 3 === 1 ? 0.5 : 0,
      packUnit: packUnitName || null,
    });
  }

  salesSpecs.sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i);

  const createdSales = [];
  let salesInvoiceCount = 0;

  for (const spec of salesSpecs) {
    const baseTotals = computeTotals(spec.rawItems, {
      taxPercent: dataset.taxRate,
      discountPercent: spec.discountPercent,
      paid: 0,
    });
    const paid = spec.paymentRatio === 1
      ? baseTotals.total
      : spec.paymentRatio === 0
        ? 0
        : asMoney(baseTotals.total * spec.paymentRatio);
    const totals = computeTotals(spec.rawItems, {
      taxPercent: dataset.taxRate,
      discountPercent: spec.discountPercent,
      paid,
    });

    const invoiceId = uuid();
    const invoiceNumber = `INV-${1001 + spec.i}`;
    const customer = spec.customer;
    const previousBalance = customerBalances.get(customer.id) || 0;

    await client.query(
      `INSERT INTO sales_invoices
        (id, invoice_number, customer_id, customer_name, customer_phone,
         sales_rep_id, employee_id, employee_name, price_type, previous_balance,
         subtotal, discount, tax, total, paid, remaining,
         discount_percent, tax_percent, status, date, notes,
         tenant_id, organization_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
      [
        invoiceId,
        invoiceNumber,
        customer.id,
        customer.fullName,
        customer.phone || null,
        spec.salesRepId,
        null,
        null,
        'retail',
        asMoney(previousBalance),
        totals.subtotal,
        totals.discount,
        totals.tax,
        totals.total,
        totals.paid,
        totals.remaining,
        totals.discount_percent,
        totals.tax_percent,
        totals.remaining > 0 ? 'pending' : 'paid',
        spec.date,
        'فاتورة مبيعات تجريبية',
        tenantId,
        orgId,
        atNoon(spec.date),
      ]
    );

    for (const item of totals.items) {
      await client.query(
        `INSERT INTO sales_invoice_items
          (id, invoice_id, product_id, product_name, quantity, price, discount, total,
           unit_id, unit_name, tenant_id, organization_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          uuid(),
          invoiceId,
          item.product.id,
          item.product.name,
          item.quantity,
          item.price,
          item.discount,
          item.line_total,
          item.unitId,
          item.unitName,
          tenantId,
          orgId,
        ]
      );

      await recordMovement(client, {
        tenantId,
        organizationId: orgId,
        productId: item.product.id,
        productName: item.product.name,
        unitId: item.unitId,
        changeAmount: -Number(item.quantity),
        entryType: 'sale',
        reason: 'فاتورة مبيعات تجريبية',
        referenceId: invoiceId,
        referenceNumber: invoiceNumber,
        unitCost: asMoney(item.product.cost),
        createdBy: null,
        createdByName: null,
        date: spec.date,
        allowNegative: false,
      });
    }

    await insertLedger(client, {
      tenantId,
      organizationId: orgId,
      accountId: customer.id,
      accountType: 'customer',
      entryType: 'invoice',
      referenceId: invoiceId,
      referenceNumber: invoiceNumber,
      debit: totals.total,
      credit: 0,
      description: `فاتورة مبيعات ${invoiceNumber}`,
      date: spec.date,
      metadata: { invoice_number: invoiceNumber },
    });

    if (totals.paid > 0) {
      await insertLedger(client, {
        tenantId,
        organizationId: orgId,
        accountId: customer.id,
        accountType: 'customer',
        entryType: 'payment',
        referenceId: invoiceId,
        referenceNumber: invoiceNumber,
        debit: 0,
        credit: totals.paid,
        description: `دفعة فاتورة مبيعات ${invoiceNumber}`,
        date: spec.date,
        metadata: { payment_type: 'invoice_payment', invoice_number: invoiceNumber },
      });

      await postTreasuryEntry(client, {
        tenantId,
        userId: null,
        type: 'receipt',
        amount: totals.paid,
        method: 'cash',
        partyType: 'customer',
        partyId: customer.id,
        partyName: customer.fullName,
        reference: invoiceNumber,
        description: `تحصيل فاتورة مبيعات ${invoiceNumber}`,
        txnDate: spec.date,
        sourceType: 'sales_invoice',
        sourceId: invoiceId,
        sourceKey: 'payment',
      });
    }

    customerBalances.set(customer.id, previousBalance + totals.remaining);
    salesInvoiceCount += 1;

    createdSales.push({
      id: invoiceId,
      invoiceNumber,
      customer,
      items: totals.items,
      date: spec.date,
      discountPercent: spec.discountPercent,
      remaining: totals.remaining,
    });
  }

  // ── Two sales returns: one approved (with effects), one pending ──
  let returnCount = 0;
  let approvedReturnCount = 0;
  const wantedReturns = Math.min(dataset.returnCount || 0, createdSales.length);
  const returnCandidates = [
    ...createdSales.filter((s) => Number(s.remaining) > 0).reverse(),
    ...createdSales.filter((s) => Number(s.remaining) <= 0).reverse(),
  ];

  for (let r = 0; r < wantedReturns; r += 1) {
    const sale = returnCandidates[r];
    const item = sale?.items?.[0];
    if (!sale || !item) continue;

    const returnId = uuid();
    const returnNumber = `RET-${1001 + r}`;
    const date = daysAgo(1 + r * 2);
    const isApproved = r === 0;
    const status = isApproved ? 'approved' : 'pending';

    const returnRawItems = [
      {
        product: item.product,
        quantity: 1,
        price: item.price,
        unitId: item.unitId,
        unitName: item.unitName,
      },
    ];
    const returnTotals = computeTotals(returnRawItems, {
      taxPercent: dataset.taxRate,
      discountPercent: sale.discountPercent || 0,
      paid: 0,
    });
    const returnItem = returnTotals.items[0];

    await client.query(
      `INSERT INTO returns
        (id, return_number, type, invoice_id, customer_id, customer_name,
         subtotal, discount, tax, total, reason, status, date, notes,
         tenant_id, organization_id, created_at)
       VALUES ($1,$2,'sales_return',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        returnId,
        returnNumber,
        sale.id,
        sale.customer.id,
        sale.customer.fullName,
        returnTotals.subtotal,
        returnTotals.discount,
        returnTotals.tax,
        returnTotals.total,
        'مرتجع تجريبي',
        status,
        date,
        isApproved
          ? 'مرتجع مبيعات تجريبي معتمد'
          : 'مرتجع مبيعات تجريبي بانتظار الاعتماد',
        tenantId,
        orgId,
        atNoon(date),
      ]
    );

    await client.query(
      `INSERT INTO return_items
        (id, return_id, product_id, product_name, quantity, price, total, reason, unit_id,
         tenant_id, organization_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        uuid(),
        returnId,
        item.product.id,
        item.product.name,
        returnItem.quantity,
        returnItem.price,
        returnItem.line_total,
        'مرتجع تجريبي',
        item.unitId,
        tenantId,
        orgId,
      ]
    );

    if (isApproved) {
      await recordMovement(client, {
        tenantId,
        organizationId: orgId,
        productId: item.product.id,
        productName: item.product.name,
        unitId: item.unitId,
        changeAmount: Math.abs(Number(returnItem.quantity || 0)),
        entryType: 'sales_return',
        reason: 'مرتجع مبيعات',
        referenceId: returnId,
        referenceNumber: returnNumber,
        unitCost: Number(returnItem.price || 0),
        createdBy: null,
        createdByName: null,
        date,
        allowNegative: false,
      });

      await insertLedger(client, {
        tenantId,
        organizationId: orgId,
        accountId: sale.customer.id,
        accountType: 'customer',
        entryType: 'return',
        referenceId: returnId,
        referenceNumber: returnNumber,
        debit: 0,
        credit: returnTotals.total,
        description: `مرتجع مبيعات ${returnNumber}`,
        date,
        metadata: { return_type: 'sales_return' },
      });

      await postTreasuryEntry(client, {
        tenantId,
        userId: null,
        type: 'payment',
        amount: returnTotals.total,
        method: 'cash',
        partyType: 'customer',
        partyId: sale.customer.id,
        partyName: sale.customer.fullName,
        reference: returnNumber,
        description: `استرداد مرتجع ${returnNumber}`,
        txnDate: date,
        sourceType: 'return',
        sourceId: returnId,
        sourceKey: 'refund',
      });

      approvedReturnCount += 1;
    }

    returnCount += 1;
  }

  // ── Operating expenses ───────────────────────────────────────
  const expenseCategoryIds = new Map();
  const expenseCategories = dataset.operatingExpenses || [];
  for (const category of expenseCategories) {
    const id = uuid();
    await client.query(
      `INSERT INTO operating_expenses
        (id, tenant_id, organization_id, name, description, color, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,true)`,
      [
        id,
        tenantId,
        orgId,
        category.name,
        category.description || null,
        category.color || '#e74c3c',
      ]
    );
    expenseCategoryIds.set(category.name, id);
  }

  let expenseEntryCount = 0;
  let paidExpenseCount = 0;
  const expenseRows = dataset.expenses || [];

  for (let i = 0; i < expenseRows.length; i += 1) {
    const item = expenseRows[i];
    const entryId = uuid();
    const date = daysAgo(item.daysAgo ?? 5);
    const amount = asMoney(item.amount || 0);
    const paid = Math.min(amount, asMoney(item.paidAmount || 0));
    const expenseId = expenseCategoryIds.get(item.category) || null;
    const paymentMethod = item.paymentMethod || 'cash';

    await client.query(
      `INSERT INTO operating_expense_entries
        (id, tenant_id, organization_id, expense_id, employee_id, worker_role,
         entry_type, description, vendor_name, notes, amount, paid_amount,
         expense_date, due_date, payment_method, created_by)
       VALUES ($1,$2,$3,$4,NULL,NULL,$5,$6,$7,$8,$9,$10,$11,NULL,$12,NULL)`,
      [
        entryId,
        tenantId,
        orgId,
        expenseId,
        item.entryType || 'other',
        item.description,
        item.vendorName || null,
        item.notes || 'مصروف تجريبي',
        amount,
        paid,
        date,
        paymentMethod,
      ]
    );

    if (paid > 0) {
      const ledger = await insertLedger(client, {
        tenantId,
        organizationId: orgId,
        accountId: expenseId,
        accountType: 'expense',
        entryType: 'expense',
        referenceId: entryId,
        referenceNumber: `EXP-DEMO-${1001 + i}`,
        debit: paid,
        credit: 0,
        description: item.description,
        date,
        metadata: {
          expense_type: item.entryType || 'other',
          vendor_name: item.vendorName || null,
        },
      });

      if (ledger?.id) {
        await client.query(
          `UPDATE operating_expense_entries
              SET ledger_entry_id = $1, updated_at = NOW()
            WHERE id = $2 AND tenant_id = $3`,
          [ledger.id, entryId, tenantId]
        );
      }

      await postTreasuryEntry(client, {
        tenantId,
        userId: null,
        type: 'payment',
        amount: paid,
        method: paymentMethod,
        partyType: 'other',
        partyName: item.vendorName || null,
        reference: entryId,
        description: item.description,
        txnDate: date,
        sourceType: 'expense',
        sourceId: entryId,
        sourceKey: 'payment',
      });

      paidExpenseCount += 1;
    }

    expenseEntryCount += 1;
  }

  // ── Recalculate party balances from ledger ──────────────────
  await client.query(
    `UPDATE customers c
        SET balance = COALESCE((
              SELECT SUM(le.debit) - SUM(le.credit)
                FROM ledger_entries le
               WHERE le.tenant_id = $1
                 AND le.account_id = c.id
                 AND le.account_type = 'customer'
            ), 0),
            total_purchases = COALESCE((
              SELECT SUM(si.total)
                FROM sales_invoices si
               WHERE si.tenant_id = $1 AND si.customer_id = c.id
            ), 0),
            total_paid = COALESCE((
              SELECT SUM(si.paid)
                FROM sales_invoices si
               WHERE si.tenant_id = $1 AND si.customer_id = c.id
            ), 0),
            updated_at = NOW()
      WHERE c.tenant_id = $1`,
    [tenantId]
  );

  await client.query(
    `UPDATE suppliers s
        SET balance = COALESCE((
              SELECT SUM(le.credit) - SUM(le.debit)
                FROM ledger_entries le
               WHERE le.tenant_id = $1
                 AND le.account_id = s.id
                 AND le.account_type = 'supplier'
            ), 0),
            total_paid = COALESCE((
              SELECT SUM(le.debit)
                FROM ledger_entries le
               WHERE le.tenant_id = $1
                 AND le.account_id = s.id
                 AND le.account_type = 'supplier'
                 AND le.entry_type = 'payment'
            ), 0),
            updated_at = NOW()
      WHERE s.tenant_id = $1`,
    [tenantId]
  );

  // ── A simple open accounting period for the current fiscal year ──
  const currentYear = new Date().getFullYear();
  const periodStart = `${currentYear}-01-01`;
  const periodEnd = `${currentYear}-12-31`;
  const existingPeriod = await client.query(
    `SELECT id FROM accounting_periods
      WHERE tenant_id = $1 AND period_type = 'year'
        AND period_start = $2 AND period_end = $3
      LIMIT 1`,
    [tenantId, periodStart, periodEnd]
  );

  if (!existingPeriod.rows[0]) {
    const periodId = uuid();
    await client.query(
      `INSERT INTO accounting_periods
        (id, tenant_id, organization_id, period_type, period_start, period_end,
         fiscal_year, status)
       VALUES ($1,$2,$3,'year',$4,$5,$6,'open')`,
      [periodId, tenantId, orgId, periodStart, periodEnd, currentYear]
    );
    await client.query(
      `INSERT INTO period_closing_log
        (tenant_id, period_id, action, action_by, action_by_name, snapshot)
       VALUES ($1,$2,'create',NULL,NULL,'{}'::jsonb)`,
      [tenantId, periodId]
    );
  }

  // ── An open cash shift for the default cash account ──────────
  let openShiftCount = 0;
  if (treasuryAccountId) {
    const existingShift = await client.query(
      `SELECT id FROM cash_shifts
        WHERE tenant_id = $1 AND account_id = $2 AND status = 'open'
        LIMIT 1`,
      [tenantId, treasuryAccountId]
    );

    if (existingShift.rows[0]) {
      openShiftCount = 1;
    } else {
      const accountRes = await client.query(
        `SELECT current_balance FROM treasury_accounts
          WHERE id = $1 AND tenant_id = $2`,
        [treasuryAccountId, tenantId]
      );
      const openingBalance = asMoney(accountRes.rows[0]?.current_balance || 0);

      await client.query(
        `INSERT INTO cash_shifts
          (id, tenant_id, account_id, user_id, opening_balance, status, opened_at)
         VALUES ($1,$2,$3,NULL,$4,'open',clock_timestamp())`,
        [uuid(), tenantId, treasuryAccountId, openingBalance]
      );
      openShiftCount = 1;
    }
  }

  summary.counts = {
    regions: dataset.regions.length,
    categories: dataset.categories.length,
    companies: dataset.companies.length,
    units: dataset.units.length,
    salesReps: dataset.salesReps.length,
    products: products.length,
    customers: customers.length,
    suppliers: supplierRows.length,
    purchaseInvoices: purchaseInvoiceCount,
    salesInvoices: salesInvoiceCount,
    returns: returnCount,
    approvedReturns: approvedReturnCount,
    operatingExpenses: expenseCategories.length,
    expenseEntries: expenseEntryCount,
    paidExpenseEntries: paidExpenseCount,
    accountingPeriods: 1,
    openCashShifts: openShiftCount,
  };

  return summary;
}

async function seedTrialDemoData(client, { tenantId, organizationId = null }) {
  const info = await getTrialDemoDataset(tenantId, client);
  if (!info.supported) throw unsupportedCurrencyError();

  const existing = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM products WHERE tenant_id = $1
     ) AS seeded`,
    [tenantId]
  );
  if (existing.rows[0]?.seeded) {
    const err = new Error('بيانات التجربة موجودة بالفعل');
    err.statusCode = 409;
    err.code = 'demo_already_seeded';
    throw err;
  }

  const summary = await runWithCurrency(
    { code: info.currency, decimals: info.meta?.decimals },
    () =>
      populateTrialDemoData(client, {
        tenantId,
        organizationId,
        dataset: info.dataset,
      })
  );

  return { mode: 'seed', ...summary };
}

async function resetTrialDemoData(client, { tenantId }) {
  const info = await getTrialDemoDataset(tenantId, client);
  if (!info.supported) throw unsupportedCurrencyError();

  await clearTrialDemoData(client, tenantId);
  // Restore the empty default treasury that is created at trial signup.
  await ensureDefaultTreasury(client, tenantId);

  return {
    mode: 'reset',
    country: info.dataset.country,
    currency: info.dataset.currency,
    counts: {
      products: 0,
      customers: 0,
      suppliers: 0,
      purchaseInvoices: 0,
      salesInvoices: 0,
      returns: 0,
      approvedReturns: 0,
      operatingExpenses: 0,
      expenseEntries: 0,
      accountingPeriods: 0,
      openCashShifts: 0,
    },
  };
}

module.exports = {
  getTrialDemoDataset,
  getTrialDemoStatus,
  clearTrialDemoData,
  populateTrialDemoData,
  seedTrialDemoData,
  resetTrialDemoData,
};
