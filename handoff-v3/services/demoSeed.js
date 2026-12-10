// backend-patches/services/demoSeed.js
// ═══════════════════════════════════════════════════════════════════
//  🎬 demoSeed — زرع بيانات تجريبية متماسكة داخل tenant واحد
//  ✅ معاملة واحدة (يمرّرها المستدعي)
//  ✅ Idempotent عبر demo_seeds
//  ✅ يتبع مخطط Neon الفعلي (positions/constraints)
//  ⚠️ يتطلب اتصال owner (يتجاوز RLS)
// ═══════════════════════════════════════════════════════════════════

const crypto = require('crypto');

const VERSION = '1.0';

const q = (client, sql, params) => client.query(sql, params);

async function alreadySeeded(client, tenantId) {
  const { rows } = await q(
    client,
    `SELECT 1 FROM public.demo_seeds WHERE tenant_id = $1 LIMIT 1`,
    [tenantId]
  );
  return rows.length > 0;
}

/**
 * @param {import('pg').PoolClient} client
 * @param {object} opts
 * @param {string} opts.tenantId
 * @param {string} opts.userId
 * @returns {Promise<{seeded:boolean, tenantId:string, counts:object}>}
 */
async function seedDemoTenant(client, { tenantId, userId }) {
  if (!tenantId || !userId) throw new Error('tenantId and userId are required');
  if (await alreadySeeded(client, tenantId)) {
    return { seeded: false, tenantId, counts: {}, reason: 'already_seeded' };
  }

  // ── 1. وسم المحل تجريبيًا ──
  await q(
    client,
    `UPDATE public.tenants SET is_demo = true WHERE id = $1`,
    [tenantId]
  );

  // ── 2. الصلاحيات (كتالوج فارغ = سماح خلفي) ──
  await q(
    client,
    `INSERT INTO public.settings (tenant_id, key, value, description, category)
     VALUES ($1, 'role_permissions', '{}', 'Demo permissions', 'general')
     ON CONFLICT (tenant_id, key) DO NOTHING`,
    [tenantId]
  );

  // ── 3. الوحدات ──
  const baseUnit = crypto.randomUUID();
  const cartonUnit = crypto.randomUUID();
  await q(
    client,
    `INSERT INTO public.units
       (id, tenant_id, name, symbol, type, conversion_factor, is_base, is_active)
     VALUES ($1,$3,'قطعة','قطعة','count',1,true,true),
            ($2,$3,'كرتون','كرتون','count',12,false,true)`,
    [baseUnit, cartonUnit, tenantId]
  );

  // ── 4. التصنيف والشركة ──
  const categoryId = (
    await q(
      client,
      `INSERT INTO public.categories (tenant_id, name) VALUES ($1,'مواد غذائية') RETURNING id`,
      [tenantId]
    )
  ).rows[0].id;

  const companyId = (
    await q(
      client,
      `INSERT INTO public.companies (tenant_id, name) VALUES ($1,'شركة تجريبية') RETURNING id`,
      [tenantId]
    )
  ).rows[0].id;

  // ── 5. المنتجات + الوحدات + المخزون + سجل افتتاحي ──
  const productsDef = [
    { name: 'أرز بسمتي 5 كجم', base: 120, min: 10, cost: 2.5, retail: 4, carton: 10, cartonMin: 2 },
    { name: 'زيت زيتون 1 لتر', base: 60, min: 8, cost: 4, retail: 6.5, carton: 5, cartonMin: 1 },
    { name: 'سكر أبيض 2 كجم', base: 24, min: 6, cost: 1.2, retail: 2, carton: 2, cartonMin: 1 },
    { name: 'شاي أحمر 400 جم', base: 6, min: 10, cost: 1.5, retail: 2.5, carton: 0, cartonMin: 1 },
  ];

  const products = [];
  let barcodeSeq = 1;
  for (const def of productsDef) {
    const productId = (
      await q(
        client,
        `INSERT INTO public.products (tenant_id, name, category_id, company_id)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [tenantId, def.name, categoryId, companyId]
      )
    ).rows[0].id;

    // وحدة الأساس
    await q(
      client,
      `INSERT INTO public.product_units
         (tenant_id, product_id, unit_id, quantity, min_quantity, cost,
          retail_price, wholesale_price, conversion_factor, barcode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9)`,
      [
        tenantId, productId, baseUnit, def.base, def.min, def.cost,
        def.retail, def.retail - 0.5, `DEMO-${String(barcodeSeq++).padStart(4, '0')}`,
      ]
    );
    await q(
      client,
      `INSERT INTO public.stock (tenant_id, product_id, unit_id, quantity, min_quantity)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id, product_id, unit_id)
       DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = NOW()`,
      [tenantId, productId, baseUnit, def.base, def.min]
    );
    await q(
      client,
      `INSERT INTO public.inventory_log
         (tenant_id, product_id, product_name, unit_id, change_amount,
          previous_qty, new_qty, entry_type, reason, unit_cost, total_value,
          date, base_quantity, conversion_factor)
       VALUES ($1,$2,$3,$4,$5,0,$5,'opening','رصيد افتتاحي تجريبي',$6,$7,
               CURRENT_DATE,$5,1)`,
      [tenantId, productId, def.name, baseUnit, def.base, def.cost, def.base * def.cost]
    );

    // الوحدة الفرعية (إن وُجدت كمية)
    if (def.carton > 0) {
      await q(
        client,
        `INSERT INTO public.product_units
           (tenant_id, product_id, unit_id, quantity, min_quantity, cost,
            retail_price, wholesale_price, conversion_factor, barcode)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,12,$9)`,
        [
          tenantId, productId, cartonUnit, def.carton, def.cartonMin,
          def.cost * 12, def.retail * 12, (def.retail - 0.5) * 12,
          `DEMO-${String(barcodeSeq++).padStart(4, '0')}`,
        ]
      );
      await q(
        client,
        `INSERT INTO public.stock (tenant_id, product_id, unit_id, quantity, min_quantity)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, product_id, unit_id)
         DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = NOW()`,
        [tenantId, productId, cartonUnit, def.carton, def.cartonMin]
      );
    }

    products.push({ id: productId, ...def });
  }

  // ── 6. المندوب والعملاء والموردون ──
  const repId = (
    await q(
      client,
      `INSERT INTO public.sales_reps (tenant_id, full_name, phone, email, is_active)
       VALUES ($1,'مندوب تجريبي','92222222','rep.demo@example.test',true) RETURNING id`,
      [tenantId]
    )
  ).rows[0].id;

  const customerIds = [];
  for (const [i, c] of [
    ['أحمد التجريبي', '90000001'],
    ['سارة التجريبية', '90000002'],
    ['خالد التجريبي', '90000003'],
  ].entries()) {
    const row = await q(
      client,
      `INSERT INTO public.customers
         (tenant_id, full_name, phone, balance, opening_balance, sales_rep_id)
       VALUES ($1,$2,$3,0,0,$4) RETURNING id`,
      [tenantId, c[0], c[1], repId]
    );
    customerIds.push(row.rows[0].id);
  }

  const supplierIds = [];
  for (const [i, s] of [
    ['مورد الأرز التجريبي', '91111111'],
    ['مورد الزيوت التجريبي', '91111112'],
  ].entries()) {
    const row = await q(
      client,
      `INSERT INTO public.suppliers
         (tenant_id, name, phone, balance, opening_balance)
       VALUES ($1,$2,$3,0,0) RETURNING id`,
      [tenantId, s[0], s[1]]
    );
    supplierIds.push(row.rows[0].id);
  }

  // ── 7. فواتير البيع + القيود ──
  const sale1 = await q(
    client,
    `INSERT INTO public.sales_invoices
       (invoice_number, tenant_id, customer_id, customer_name, sales_rep_id,
        subtotal, discount, tax, total, paid, remaining, status, date)
     VALUES ('DEMO-S-0001',$1,$2,'أحمد التجريبي',$3,100,0,5,105,105,0,'paid',CURRENT_DATE)
     RETURNING id, invoice_number`,
    [tenantId, customerIds[0], repId]
  );
  await q(
    client,
    `INSERT INTO public.sales_invoice_items
       (invoice_id, tenant_id, product_id, product_name, quantity, price,
        discount, total, unit_id, unit_name)
     VALUES ($1,$2,$3,$4,10,10,0,100,$5,'قطعة')`,
    [sale1.rows[0].id, tenantId, products[0].id, products[0].name, baseUnit]
  );
  await q(
    client,
    `INSERT INTO public.ledger_entries
       (tenant_id, account_id, account_type, entry_type, reference_id, reference_number,
        debit, credit, description, entry_date, metadata)
     VALUES ($1,$2,'customer','invoice',$3,'DEMO-S-0001',105,0,'فاتورة بيع تجريبية',CURRENT_DATE,'{"demo":true}'::jsonb)`,
    [tenantId, customerIds[0], sale1.rows[0].id]
  );

  // فاتورة آجلة
  await q(
    client,
    `INSERT INTO public.sales_invoices
       (invoice_number, tenant_id, customer_id, customer_name, sales_rep_id,
        subtotal, discount, tax, total, paid, remaining, status, date)
     VALUES ('DEMO-S-0002',$1,$2,'سارة التجريبية',$3,60,0,3,63,0,63,'pending',CURRENT_DATE)`,
    [tenantId, customerIds[1], repId]
  );

  // ── 8. فاتورة شراء ──
  const purchase = await q(
    client,
    `INSERT INTO public.purchase_invoices
       (invoice_number, tenant_id, supplier_id, supplier_name,
        subtotal, discount, tax, total, paid, remaining, status, date)
     VALUES ('DEMO-P-0001',$1,$2,'مورد الأرز التجريبي',60,0,3,63,63,0,'paid',CURRENT_DATE)
     RETURNING id`,
    [tenantId, supplierIds[0]]
  );
  await q(
    client,
    `INSERT INTO public.purchase_invoice_items
       (invoice_id, tenant_id, product_id, product_name, quantity, cost,
        discount, total, unit_id, unit_name)
     VALUES ($1,$2,$3,$4,20,3,0,60,$5,'قطعة')`,
    [purchase.rows[0].id, tenantId, products[0].id, products[0].name, baseUnit]
  );

  // ── 9. المصروفات ──
  const expenseId = (
    await q(
      client,
      `INSERT INTO public.operating_expenses (tenant_id, name, color)
       VALUES ($1,'إيجار','#e74c3c') RETURNING id`,
      [tenantId]
    )
  ).rows[0].id;

  await q(
    client,
    `INSERT INTO public.operating_expense_entries
       (tenant_id, expense_id, entry_type, description, amount, paid_amount,
        expense_date, payment_method)
     VALUES ($1,$2,'rent','إيجار شهر تجريبي',100,100,CURRENT_DATE,'cash')`,
    [tenantId, expenseId]
  );

  // ── 10. الخزينة ──
  const account = await q(
    client,
    `INSERT INTO public.treasury_accounts
       (tenant_id, name, type, opening_balance, current_balance, min_balance, created_by)
     VALUES ($1,'الصندوق الرئيسي','cash',1000,1000,0,$2) RETURNING id`,
    [tenantId, userId]
  );
  const accountId = account.rows[0].id;

  const txs = [
    {
      no: 'RCV-00001', type: 'receipt', amount: 105, party: 'customer',
      partyId: customerIds[0], partyName: 'أحمد التجريبي',
      ref: 'DEMO-S-0001', desc: 'تحصيل فاتورة بيع تجريبية',
      src: 'sales_invoice', srcId: sale1.rows[0].id, key: 'payment',
    },
    {
      no: 'PAY-00001', type: 'payment', amount: 63, party: 'supplier',
      partyId: supplierIds[0], partyName: 'مورد الأرز التجريبي',
      ref: 'DEMO-P-0001', desc: 'دفعة فاتورة شراء تجريبية',
      src: 'purchase_invoice', srcId: purchase.rows[0].id, key: 'payment',
    },
    {
      no: 'PAY-00002', type: 'payment', amount: 100, party: 'other',
      partyId: null, partyName: 'المالك',
      ref: 'DEMO-EXP-0001', desc: 'إيجار شهر تجريبي',
      src: 'expense', srcId: null, key: 'payment',
    },
  ];

  let balance = 1000;
  for (const tx of txs) {
    await q(
      client,
      `INSERT INTO public.treasury_transactions
         (tenant_id, account_id, voucher_no, type, amount, method,
          party_type, party_id, party_name, reference, description,
          txn_date, source_type, source_id, source_key, created_by)
       VALUES ($1,$2,$3,$4,$5,'cash',$6,$7,$8,$9,$10,CURRENT_DATE,$11,$12,$13,$14)`,
      [
        tenantId, accountId, tx.no, tx.type, tx.amount, tx.party,
        tx.partyId, tx.partyName, tx.ref, tx.desc,
        tx.src, tx.srcId, tx.key, userId,
      ]
    );
    balance += tx.type === 'receipt' ? tx.amount : -tx.amount;
  }
  await q(
    client,
    `UPDATE public.treasury_accounts SET current_balance = $2 WHERE id = $1`,
    [accountId, balance]
  );

  // وردية مفتوحة
  await q(
    client,
    `INSERT INTO public.cash_shifts
       (tenant_id, account_id, user_id, opening_balance, status)
     VALUES ($1,$2,$3,$4,'open')`,
    [tenantId, accountId, userId, balance]
  );

  // ── 11. الولاء + إشعار ترحيب ──
  for (const cid of customerIds.slice(0, 2)) {
    await q(
      client,
      `INSERT INTO public.loyalty_points
         (tenant_id, customer_id, points, total_points_earned, tier)
       VALUES ($1,$2,10,10,'bronze')
       ON CONFLICT (tenant_id, customer_id) DO NOTHING`,
      [tenantId, cid]
    );
  }

  await q(
    client,
    `INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
     VALUES ($1,$2,'مرحبًا بك في المتجر التجريبي','هذه بيانات تجريبية — يمكنك تعديلها أو حذفها.','info','/store')`,
    [tenantId, userId]
  );

  // ── 12. تسجيل الزرع ──
  await q(
    client,
    `INSERT INTO public.demo_seeds (tenant_id, seeded_by, version)
     VALUES ($1,$2,$3)`,
    [tenantId, userId, VERSION]
  );

  return {
    seeded: true,
    tenantId,
    counts: {
      products: products.length,
      customers: customerIds.length,
      suppliers: supplierIds.length,
      invoices: 2,
      purchases: 1,
      expenses: 1,
      treasury_transactions: txs.length,
      balance,
    },
  };
}

/** حذف بيانات متجر تجريبي بالكامل (CASCADE) */
async function resetDemoTenant(client, { tenantId }) {
  const { rows } = await q(
    client,
    `SELECT is_demo FROM public.tenants WHERE id = $1`,
    [tenantId]
  );
  if (!rows[0]?.is_demo) throw new Error('TENANT_NOT_DEMO');
  await q(client, `DELETE FROM public.tenants WHERE id = $1 AND is_demo = true`, [tenantId]);
  return { deleted: true, tenantId };
}

module.exports = { seedDemoTenant, resetDemoTenant, VERSION };
