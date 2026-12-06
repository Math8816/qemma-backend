// ═══════════════════════════════════════════════
//  tests/api.integration.js
//  اختبار تكامل اختياري — يحتاج خادمًا يعمل وقاعدة بيانات
//
//  التشغيل:
//    API_BASE=http://127.0.0.1:4100 node tests/api.integration.js
//
//  ينشئ مستخدمًا تجريبيًا في أول مستأجر، يجري الفحوص، ثم ينظّفه.
// ═══════════════════════════════════════════════

require('dotenv').config();

const { Client } = require('pg');
const bcrypt = require('bcrypt');

const API = process.env.API_BASE || 'http://127.0.0.1:4100';

let pass = 0;
let fail = 0;

const ok = (name, detail = '') => {
  pass += 1;
  console.log(`✅ PASS — ${name}${detail ? ` (${detail})` : ''}`);
};
const bad = (name, detail = '') => {
  fail += 1;
  console.log(`❌ FAIL — ${name}${detail ? ` (${detail})` : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    signal: AbortSignal.timeout(30000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body, headers: res.headers };
}

(async () => {
  const admin = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: false,
  });

  let userId = null;
  let tenantId = null;

  try {
    await admin.connect();

    // ─── جهوزية الخادم ───
    let ready = false;
    for (let i = 0; i < 20; i++) {
      try {
        const r = await req('/health');
        if (r.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // لم يبدأ بعد
      }
      await sleep(500);
    }

    if (!ready) {
      bad('الخادم يعمل', API);
      process.exitCode = 1;
      return;
    }
    ok('الخادم يعمل', API);

    // ─── تجهيز مستخدم تجريبي ───
    const tenant = (await admin.query('SELECT id FROM tenants LIMIT 1')).rows[0];
    if (!tenant) {
      bad('وجود مستأجر للاختبار');
      process.exitCode = 1;
      return;
    }
    tenantId = tenant.id;

    const email = `api-test-${Date.now()}@test.local`;
    const hash = await bcrypt.hash('Test123456!', 10);
    userId = (
      await admin.query(
        `INSERT INTO users (id, email, full_name, role, password_hash, tenant_id, is_active, invite_status)
         VALUES (gen_random_uuid(), $1, 'API Test', 'store_manager', $2, $3, true, 'accepted')
         RETURNING id`,
        [email, hash, tenantId]
      )
    ).rows[0].id;

    // ─── تسجيل الدخول ───
    const login = await req('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Test123456!' }),
    });

    if (login.status !== 200 || !login.body.access_token) {
      bad('تسجيل الدخول', `${login.status} ${JSON.stringify(login.body).slice(0, 120)}`);
      process.exitCode = 1;
      return;
    }
    ok('تسجيل الدخول', login.status);

    const auth = {
      Authorization: 'Bearer ' + login.body.access_token,
      'Content-Type': 'application/json',
    };

    // ─── قراءات ───
    const reads = [
      ['users', '/api/generic/users'],
      ['products', '/api/products/rls/list'],
      ['sales invoices', '/api/sales-invoices/rls/list'],
      ['purchase invoices', '/api/purchase-invoices/rls/list'],
      ['stock', '/api/stock/rls/list'],
      ['audit', '/api/audit/rls/list'],
      ['notifications', '/api/notifications/rls/list'],
      ['storage buckets', '/storage/v1/buckets'],
      ['storage list', '/storage/v1/list/attachments'],
      ['backups', '/api/backup/list'],
    ];

    for (const [name, path] of reads) {
      const r = await req(path, { headers: auth });
      r.status === 200 ? ok(`قراءة ${name}`, r.status) : bad(`قراءة ${name}`, r.status);
    }

    // ─── كتابة (queryAsUser) ───
    const created = await req('/api/generic/products', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ name: 'منتج اختبار تكامل', tenant_id: tenantId }),
    });
    created.status === 201
      ? ok('إنشاء منتج')
      : bad('إنشاء منتج', `${created.status} ${JSON.stringify(created.body).slice(0, 100)}`);

    if (created.body?.data?.id) {
      const del = await req('/api/generic/products/' + created.body.data.id, {
        method: 'DELETE',
        headers: auth,
      });
      del.status === 200 ? ok('حذف منتج', del.status) : bad('حذف منتج', del.status);
    }

    // ─── كتابة (معاملة pool.connect) ───
    const customer = await req('/api/customers/rls', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ full_name: 'عميل اختبار تكامل', phone: '00000000' }),
    });
    customer.status === 201
      ? ok('إنشاء عميل (معاملة)')
      : bad('إنشاء عميل', `${customer.status} ${JSON.stringify(customer.body).slice(0, 100)}`);

    if (customer.body?.data?.id) {
      await admin.query('DELETE FROM ledger_entries WHERE account_id = $1', [
        customer.body.data.id,
      ]);
      await admin.query('DELETE FROM customers WHERE id = $1', [customer.body.data.id]);
    }

    // ─── عزل المستأجرين ───
    const other = await admin.query(
      'SELECT tenant_id FROM users WHERE tenant_id IS NOT NULL AND tenant_id <> $1 LIMIT 1',
      [tenantId]
    );

    if (other.rows.length > 0) {
      const leak = await req('/api/generic/customers?tenant_id=' + other.rows[0].tenant_id, {
        headers: auth,
      });
      leak.body?.count === 0
        ? ok('عزل المستأجرين', '0 rows')
        : bad('عزل المستأجرين', `count=${leak.body?.count}`);
    }

    // ─── رفض الفلاتر غير الصالحة (بدل 500) ───
    const err = await req('/api/generic/users?filter[0][op]=eq&filter[0][col]=id&filter[0][val]=bad-uuid', {
      headers: auth,
    });
    err.status === 400 &&
    err.body?.error === 'invalid_filter' &&
    err.body?.request_id
      ? ok('رفض فلتر UUID غير صالح', 400)
      : bad('رفض فلتر UUID غير صالح', `${err.status} ${JSON.stringify(err.body).slice(0, 120)}`);

    // ─── رفض معرّفات UUID غير الصالحة (params + body) ───
    const badParam = await req('/api/tenants/rls/undefined', { headers: auth });
    badParam.status === 400 && badParam.body?.error === 'invalid_tenant_id'
      ? ok('رفض tenant_id غير صالح في المسار', 400)
      : bad('رفض tenant_id في المسار', `${badParam.status} ${JSON.stringify(badParam.body).slice(0, 100)}`);

    const badBody = await req('/api/generic/settings', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tenant_id: 'undefined', key: 'x' }),
    });
    badBody.status === 400 && badBody.body?.error === 'invalid_tenant_id'
      ? ok('رفض tenant_id غير صالح في الجسم', 400)
      : bad('رفض tenant_id في الجسم', `${badBody.status} ${JSON.stringify(badBody.body).slice(0, 100)}`);

    // ─── حماية التخزين ───
    const anon = await req('/storage/v1/list/backups');
    anon.status === 401 ? ok('التخزين محمي', anon.status) : bad('التخزين محمي', anon.status);

    // ─── تقارير مجمّعة ───
    const repReturns = await req('/api/reports/returns?days=365', { headers: auth });
    repReturns.status === 200 && typeof repReturns.body?.stats?.total === 'number'
      ? ok('تقرير المرتجعات', `total=${repReturns.body.stats.total}`)
      : bad('تقرير المرتجعات', repReturns.status);

    const repSales = await req('/api/reports/invoices?type=sales&days=365', { headers: auth });
    repSales.status === 200 && Array.isArray(repSales.body?.invoices)
      ? ok('تقرير فواتير البيع', `rows=${repSales.body.invoices.length}`)
      : bad('تقرير فواتير البيع', repSales.status);

    const repPurch = await req('/api/reports/invoices?type=purchase&days=365', { headers: auth });
    repPurch.status === 200 && Array.isArray(repPurch.body?.invoices)
      ? ok('تقرير فواتير الشراء', `rows=${repPurch.body.invoices.length}`)
      : bad('تقرير فواتير الشراء', repPurch.status);

    const repCustomers = await req('/api/reports/customers?days=365', { headers: auth });
    repCustomers.status === 200 && typeof repCustomers.body?.stats?.totalCustomers === 'number'
      ? ok('تقرير العملاء', `customers=${repCustomers.body.stats.totalCustomers}`)
      : bad('تقرير العملاء', repCustomers.status);

    const repProfit = await req('/api/reports/profit?days=365', { headers: auth });
    repProfit.status === 200 && typeof repProfit.body?.total?.totalRevenue === 'number'
      ? ok('تقرير الأرباح', `revenue=${repProfit.body.total.totalRevenue}`)
      : bad('تقرير الأرباح', repProfit.status);

    console.log(`\nالنتيجة: ${pass} ناجح، ${fail} فاشل`);
    if (fail > 0) process.exitCode = 1;
  } catch (err) {
    console.error('❌ خطأ:', err.message);
    process.exitCode = 1;
  } finally {
    try {
      if (userId) {
        await admin.query('DELETE FROM refresh_tokens WHERE user_id = $1', [userId]);
        await admin.query('DELETE FROM audit_log WHERE user_id = $1', [userId]);
        await admin.query('DELETE FROM users WHERE id = $1', [userId]);
      }
    } catch (err) {
      console.error('⚠️ تنظيف:', err.message);
    }
    await admin.end().catch(() => {});
  }
})();
