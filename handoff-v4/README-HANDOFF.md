# 📦 حزمة تسليم Backend — قسم الخزينة (كاملة)

> ✅ **الحالة: طُبّقت على الخادم (Neon) — 12/12 اختبار قبول ناجح.**
> الملفات هنا **مطابقة بالهاش** للنسخ المطبقة:
> - `treasury.js` = `d552372c…`
> - `021_treasury_shifts.sql` = `ded6f407…`
> - `treasuryPosting.js` = `f9b9f0e4…`
>
> **تعديل بيئة المشروع:** المفاتيح الأجنبية تستخدم `public.users(id)` وليس `auth.users(id)`.
> حُدّثت كل ملفات الترحيل (018/020/021) في هذه الحزمة.

> **الغرض:** مرجع الخادم الكامل لقسم الخزينة.
> **ملاحظة:** `routes/treasury.js` القديم (13.8KB) كان MVP ناقصًا — النسخة هنا (33KB) هي المعتمدة.

---

## 1) ترتيب التنفيذ

```
1. migrations/018_treasury.sql
2. migrations/019_treasury_sources.sql
3. migrations/020_treasury_transfers_counts.sql
4. migrations/021_treasury_shifts.sql
5. services/treasuryPosting.js        (إضافة/استبدال)
6. routes/treasury.js                 (استبدال كامل)
7. server.js                          (سطران: require + mount)
8. routes/salesInvoices.js            (دمج 3 مقاطع)
9. routes/purchaseInvoices.js         (دمج 3 مقاطع)
10. routes/returns.js                 (دمج مقطع واحد)
11. routes/expenses.js                (دمج 3 مقاطع)
12. routes/ledger.js                  (دمج مقطع تسوية الحسابات)
13. إعادة تشغيل الخادم
```

> ⚠️ الخطوات 8–11: **لا تستبدل الملف كاملًا** إن كان على الخادم أحدث من النسخة هنا.
> ادمج المقاطع الموصوفة في القسم 5.

---

## 2) قاعدة البيانات

شغّل بالترتيب (كلها Idempotent):

```bash
psql "$DATABASE_URL" -f migrations/018_treasury.sql
psql "$DATABASE_URL" -f migrations/019_treasury_sources.sql
psql "$DATABASE_URL" -f migrations/020_treasury_transfers_counts.sql
psql "$DATABASE_URL" -f migrations/021_treasury_shifts.sql
```

| الملف | ينشئ |
|---|---|
| 018 | `treasury_accounts` · `treasury_transactions` + RLS + فهارس |
| 019 | `source_type` · `source_id` · `source_key` + فهرس فريد (منع الازدواج) |
| 020 | `treasury_transfers` · `cash_counts` + RLS |
| 021 | `cash_shifts` + فهرس وردية مفتوحة واحدة لكل صندوق |

### تحقق بعد الترحيل
```sql
SELECT to_regclass('public.treasury_accounts'),
       to_regclass('public.treasury_transactions'),
       to_regclass('public.treasury_transfers'),
       to_regclass('public.cash_counts'),
       to_regclass('public.cash_shifts');
-- كلها يجب ألا تكون NULL

SELECT column_name FROM information_schema.columns
WHERE table_name = 'treasury_transactions'
  AND column_name IN ('source_type','source_id','source_key');
-- 3 صفوف

SELECT indexname FROM pg_indexes
WHERE tablename IN ('treasury_transactions','cash_shifts')
  AND indexname IN ('uq_treasury_source','uq_cash_shift_open_account');
-- صفان
```

---

## 3) المسار والتركيب

### خدمات
```
services/treasuryPosting.js  →  src/services/treasuryPosting.js
```

### مسار الخزينة
```
routes/treasury.js  →  src/routes/treasury.js
```

### server.js — سطران
```js
const treasuryRouter = loadRouter('treasury', './src/routes/treasury');
app.use('/api/treasury', treasuryRouter);
```
ضعهما بجوار باقي المسارات (قبل `app.use(errorHandler)`).

---

## 4) متغيرات البيئة
| المتغير | الوصف | إلزامي |
|---|---|---|
| `TREASURY_DEFAULT_ACCOUNT_ID` | صندوق افتراضي للترحيل التلقائي (اختياري) | لا |

> إن لم يُضبط: يُستخدم **أول صندوق نقدي نشط** لكل منشأة.

---

## 5) دمج خطافات الربط (مهم)

الملفات `routes/salesInvoices.js` · `purchaseInvoices.js` · `returns.js` · `expenses.js`
تحتوي التعديلات التالية. ابحث عن العلامات وطبّقها:

### أ) الاستيراد (أعلى الملف — بعد آخر `require`)
```js
const { postTreasuryEntry, reverseTreasuryForSource, syncTreasuryToAmount } =
  require('../services/treasuryPosting');
```

### ب) فاتورة بيع — إنشاء (قبل `await client.query('COMMIT')` في POST)
```js
if (Number(totals.paid) > 0) {
  await postTreasuryEntry(client, {
    tenantId, userId: user.sub,
    type: 'receipt', amount: totals.paid,
    method: ['cash','card','transfer','cheque'].includes(req.body.payment_method)
      ? req.body.payment_method : 'cash',
    partyType: 'customer', partyId: customer_id || null,
    reference: invoice_number,
    description: `تحصيل فاتورة بيع ${invoice_number}`,
    txnDate: pickDate(date),
    sourceType: 'sales_invoice', sourceId: invoice.id, sourceKey: 'payment',
  });
}
```

### ج) فاتورة شراء — إنشاء
نفس النمط لكن:
```js
type: 'payment', partyType: 'supplier', partyId: supplier_id,
sourceType: 'purchase_invoice',
description: `دفعة فاتورة شراء ${invoice_number}`,
```

### د) إلغاء/حذف فاتورة (بيع وشراء)
بعد `reverseInvoiceEffects(...)`:
```js
await reverseTreasuryForSource(client, {
  tenantId, userId: user.sub,
  sourceType: 'sales_invoice', // أو purchase_invoice
  sourceId: current.id,
  reason: `عكس خزينة ${current.invoice_number}`,
});
```
وفي مسار DELETE أضف نفس الاستدعاء بعد كتلة العكس (حماية مزدوجة — idempotent).

### هـ) تعديل المدفوع (PUT)
بعد تحديث قيد العميل/المورد داخل `if (updates.paid !== undefined)`:
```js
await syncTreasuryToAmount(client, {
  tenantId, userId: user.sub,
  sourceType: 'sales_invoice', // purchase_invoice
  sourceId: current.id,
  baseType: 'receipt',         // 'payment' للشراء
  targetAmount: newPaid,
  partyType: 'customer',       // 'supplier'
  partyId: current.customer_id || null,
  reference: current.invoice_number,
  description: `تسوية دفعة ${current.invoice_number}`,
});
```

### و) المرتجعات — اعتماد/إلغاء اعتماد
قبل `COMMIT` في مسار تغيير الحالة:
- `approved` جديد: صرف لمرتجع البيع · قبض لمرتجع الشراء.
- إلغاء الاعتماد: العكس.
```js
sourceType: 'return', sourceId: returnData.id,
sourceKey: 'refund' / 'refund_reverse'
```

### ز) المصروفات
- إنشاء: `type: 'payment'` بمبلغ `paid_amount`، `sourceType: 'expense'`، `sourceKey: 'payment'`.
- حذف: `reverseTreasuryForSource(..., sourceType: 'expense', sourceId: old.id)`.
- تعديل: `syncTreasuryToAmount(..., baseType: 'payment', targetAmount: updated.paid_amount)`.

### ح) تسويات الحسابات (ledger)
في `routes/ledger.js` → `POST /rls/record-payment` قبل `COMMIT`:
```js
await postTreasuryEntry(client, {
  tenantId, userId: user.sub,
  type: isCustomer ? 'receipt' : 'payment',
  amount: numAmount,
  method: ['cash','card','transfer','cheque'].includes(paymentType) ? paymentType : 'cash',
  partyType: isCustomer ? 'customer' : 'supplier',
  partyId: accountId,
  reference: invoiceNumber || `LEDGER-${String(entry.id).slice(0, 8)}`,
  description: notes || (isCustomer ? 'تسوية حساب عميل' : 'تسوية حساب مورد'),
  txnDate: finalDate,
  sourceType: 'ledger_payment', sourceId: entry.id, sourceKey: 'payment',
});
```

> راجع النسخ المرفقة في `routes/` كمرجع دقيق للمقاطع.

---

## 6) الصلاحيات (بدون SQL)
المسار يفرض 5 قدرات جديدة:
`treasury_view` · `treasury_receipt` · `treasury_payment` · `treasury_count` · `treasury_manage`

- `store_admin` و`trial_store_admin` يتجاوزان تلقائيًا (BYPASS_ROLES).
- بقية الأدوار من `settings.role_permissions` (يمنحها المالك من `/store/role-menus`).
- **لا حاجة لتعديل middleware/permissions.js** — يدعم المفاتيح الجديدة.

### تحقق
```bash
curl -H "Authorization: Bearer $TOKEN" $API/api/treasury/summary
# 200 للمخوّل · 403 لغير المخوّل
```

---

## 7) اختبارات قبول (Backend)

| # | الاختبار | المتوقع |
|---|---|---|
| 1 | `GET /api/treasury/accounts` | 200 + `{ok:true,data:[]}` |
| 2 | `POST /api/treasury/accounts` برصيد 1000 | 201 والرصيد 1000 |
| 3 | `POST /api/treasury/transactions` قبض 250 | 201 + الرصيد 1250 |
| 4 | صرف 5000 | 409 `INSUFFICIENT_FUNDS` |
| 5 | إعادة نفس السند (نفس source) | لا ازدواج (unique) |
| 6 | `POST /transfers` 100 | رصيد الصندوقين يتغيّر · الإجمالي ثابت |
| 7 | `POST /counts` فعلي ≠ دفتري بلا سبب | 400 `REASON_REQUIRED` |
| 8 | فتح وردية ثم إغلاقها | expected/actual/difference صحيحة |
| 9 | فاتورة بيع نقدي 300 | سند قبض تلقائي 300 |
| 10 | إلغاء الفاتورة | سند عكس تلقائي |
| 11 | تعديل المدفوع 300→500 | قبض فرق 200 |
| 12 | اعتماد مرتجع بيع | سند صرف؛ إلغاء الاعتماد يعكسه |

---

## 8) قائمة الملفات في الحزمة
```
backend-handoff/
├─ README-HANDOFF.md
├─ migrations/
│  ├─ 018_treasury.sql
│  ├─ 019_treasury_sources.sql
│  ├─ 020_treasury_transfers_counts.sql
│  └─ 021_treasury_shifts.sql
├─ services/
│  └─ treasuryPosting.js
├─ routes/
│  ├─ treasury.js
│  ├─ salesInvoices.js
│  ├─ purchaseInvoices.js
│  ├─ returns.js
│  ├─ expenses.js
│  ├─ ledger.js
│  └─ trials.js
└─ server-mount.txt
```

---

## 9) ملاحظات حرجة
| # | ملاحظة |
|---|---|
| 1 | `routes/treasury.js` القديم (13.8KB) **ناقص** — استبدله بالنسخة 33KB |
| 2 | لا تنسَ 019 — بدونه لا يعمل منع الازدواج/العكس |
| 3 | `treasuryPosting.js` يجب أن يحتوي `reverseTreasuryForSource` و`syncTreasuryToAmount` |
| 4 | إن كان الخادم يملك نسخة أحدث من مسارات الفواتير: ادمج المقاطع فقط |
| 5 | RLS يعتمد `public.user_tenant_id()` — موجود في قاعدة المشروع |
| 6 | استعادة نسخة احتياطية سلسلة (organization) ما زالت تحتاج معالجة RLS منفصلة |
