# 🎬 Demo Seed — مخطط الجداول الفعلي (Neon)

> المصدر: قاعدة **Neon** الفعلية (`qemma-services`) في 2026‑12‑10.
> الملف الخام الكامل (أعمدة/قيود/FKs/triggers/RLS لكل جدول): `demo-seed-schema.txt`.
> نفّذ الزرع باتصال **owner** (neondb_owner) — يتجاوز RLS — داخل معاملة واحدة.

---

## 0) حقائق عامة قبل أي INSERT

| البند | النتيجة |
|---|---|
| Enums | **لا يوجد أي enum** — كل القيم `text` + `CHECK` |
| `is_demo` | **غير موجود في أي جدول** — يحتاج migration (انظر §8) |
| RLS | مفعّلة على كل الجداول، `FORCE` غير مفعّل ⇒ **owner يتجاوزها** |
| Triggers على الأرصدة | **لا يوجد** — كل الأرصدة تُحدَّث من التطبيق |
| Triggers الموجودة | `users_guard_write` (INSERT/UPDATE/DELETE users) · `trg_tenant_name_lock` (UPDATE tenants.name) · `trg_treasury_accounts_touch` (updated_at) |
| Generated columns | `operating_expense_entries.remaining` و`payment_status` — **لا تُدرج** |
| ملاحظة | `tenants` **لا يحتوي** `is_trial` ولا `trial_ends_at`؛ التجربة في `trial_signups` + `subscription_plan/status/expires_at` |

---

## 1) الأساس

### 1.1 `tenants`
- **إلزامي بلا default:** `name` (id له default).
- FKs: `organization_id → organizations(id) ON DELETE SET NULL`.
- RLS: select لمستخدم المحل/المالك/المطور؛ insert **للمطور فقط** (owner bypass).
- Trigger: `trg_tenant_name_lock` على UPDATE للاسم فقط — لا يؤثر على INSERT.

```sql
INSERT INTO tenants (id, name, email, subscription_plan, subscription_status,
                     is_active, subscription_started_at, subscription_expires_at)
VALUES (gen_random_uuid(), 'متجر تجريبي', 'demo@example.test', 'trial', 'active',
        true, now(), now() + interval '7 days')
RETURNING id;
```

### 1.2 `users`
- **إلزامي بلا default:** `id` (!! لا default) · `email` (UNIQUE).
- `role` default `employee` (لا CHECK — القيم مستخدمة: developer/owner/org_admin/org_accountant/store_admin/store_manager/employee/accountant/inventory_manager/cashier…).
- `tenant_id → tenants ON DELETE SET NULL`, `organization_id → organizations ON DELETE SET NULL`.
- **Trigger `guard_users_write`:** إذا وُجد JWT (`request.jwt.claim.sub`) يمنع إنشاء دور ≥ دور المنشئ. مع اتصال owner بلا JWT ⇒ يمرّ.
- RLS insert: مطوّر/منظمة/محل.

```sql
INSERT INTO users (id, email, full_name, role, tenant_id,
                   is_active, invite_status, password_hash)
VALUES (gen_random_uuid(), 'demo@example.test', 'مدير تجريبي', 'store_admin', :tenant,
        true, 'accepted', crypt('Demo#12345', gen_salt('bf')));
```
> `pgcrypto` مفعّل (`crypt/gen_salt`). للتطابق مع bcrypt في التطبيق استخدم hash جاهزًا `$2b$…`.

### 1.3 `settings`
- إلزامي: `key`؛ `value` **text** (JSON كنص)؛ UNIQUE `(tenant_id, key)`.
- `role_permissions` و`planConfig` تُخزَّن هنا كـ JSON string.
- RLS: `settings_all` (محل/مالك/مطور) + سياسات `settings_org_*`.

```sql
INSERT INTO settings (tenant_id, key, value, description, category)
VALUES (:tenant, 'role_permissions', '{}', 'Demo permissions', 'general')
ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value;
```

---

## 2) الكتالوج والمخزون

### 2.1 `units`
- إلزامي: `name`؛ `conversion_factor` default 1 (لا CHECK في الجدول!).
- **فهرس فريد جزئي:** `units_one_base_per_tenant (tenant_id) WHERE is_base` ⇒ وحدة أساس واحدة فقط.
- RLS: محل/منظمة/مطور.

```sql
INSERT INTO units (tenant_id, name, symbol, type, conversion_factor, is_base, is_active)
VALUES (:tenant, 'قطعة', 'قطعة', 'count', 1, true, true),
       (:tenant, 'كرتون', 'كرتون', 'count', 12, false, true);
```

### 2.2 `categories` / `companies`
- إلزامي: `name` فقط. FKs: tenant/organization CASCADE.

```sql
INSERT INTO categories (tenant_id, name) VALUES (:tenant, 'تصنيف تجريبي');
INSERT INTO companies  (tenant_id, name) VALUES (:tenant, 'شركة تجريبية');
```

### 2.3 `products`
- إلزامي: `name`؛ FK category/company `ON DELETE SET NULL`.

```sql
INSERT INTO products (tenant_id, name, category_id, company_id)
VALUES (:tenant, 'منتج تجريبي', :category, :company);
```

### 2.4 `product_units`
- إلزامي: `product_id` · `unit_id` · `conversion_factor` (NOT NULL DEFAULT 1، CHECK > 0).
- **UNIQUE:** `(tenant_id, product_id, unit_id)` · `(tenant_id, barcode) WHERE barcode IS NOT NULL`.
- `quantity` و`min_quantity` **caches**؛ `cost/retail_price/wholesale_price` هنا.
- **المعامل المعتمد في الكود:** `product_units.conversion_factor` أولًا ثم `units.conversion_factor` (helper `factorOf`).

```sql
INSERT INTO product_units
  (tenant_id, product_id, unit_id, quantity, min_quantity,
   cost, retail_price, wholesale_price, conversion_factor, barcode)
VALUES
  (:tenant, :product, :base_unit, 120, 10, 2.5, 4, 3.5, 1, 'DEMO-0001'),
  (:tenant, :product, :carton_unit, 10, 2, 28, 45, 40, 12, 'DEMO-0002');
```

### 2.5 `stock`
- إلزامي: `tenant_id`, `product_id`, `unit_id`.
- **UNIQUE** `(tenant_id, product_id, unit_id)` · CHECK `quantity >= 0` · `unit_id ON DELETE RESTRICT`.
- قيمة `quantity` هنا هي **cache مشتقّة** من رصيد وحدة الأساس ÷ معامل الوحدة.

```sql
INSERT INTO stock (tenant_id, product_id, unit_id, quantity, min_quantity)
VALUES (:tenant, :product, :base_unit, 120, 10),
       (:tenant, :product, :carton_unit, 10, 2)
ON CONFLICT (tenant_id, product_id, unit_id)
DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = NOW();
```

### 2.6 `inventory_log` — المصدر المرجعي للرصيد
- إلزامي: `tenant_id`, `product_id`, `change_amount`, `entry_type`.
- **`base_quantity` هو الرصيد المرجعي** في نموذج وحدة الأساس؛ UNION مع `change_amount` عند غيابه.
- لا CHECK على `entry_type` (القيم المستخدمة: opening, purchase, sale, return, adjust…).

```sql
INSERT INTO inventory_log
  (tenant_id, product_id, product_name, unit_id, change_amount,
   previous_qty, new_qty, entry_type, reason, unit_cost, total_value,
   date, base_quantity, conversion_factor)
VALUES (:tenant, :product, 'منتج تجريبي', :base_unit, 120, 0, 120,
        'opening', 'رصيد افتتاحي تجريبي', 2.5, 300, CURRENT_DATE, 120, 1);
```
> ⚠️ إذا زرعت `stock` بدون `inventory_log` فسيكون رصيد أول عملية بيع **0** لأن `recordMovement` يحسب من `SUM(base_quantity)`.

---

## 3) العلاقات

### 3.0 `sales_reps` (مندوبو المبيعات)
- **إلزامي:** `tenant_id` · `full_name`.
- `is_active` default `true` · `id` default `uuid_generate_v4()`.
- FKs: `tenant_id → tenants ON DELETE CASCADE` · `organization_id → organizations ON DELETE CASCADE`.
- **لا UNIQUE** غير المفتاح الأساسي؛ RLS: `sales_reps_all` (مطور أو نفس `tenant_id` فقط — **لا فرع organization**).
- لا triggers.
- **يُشار إليه من:** `customers.sales_rep_id` و`sales_invoices.sales_rep_id` بكلتيهما `ON DELETE SET NULL` ⇒ حذف المندوب لا يحذف العملاء/الفواتير بل يصفّر الربط.

```sql
INSERT INTO sales_reps (tenant_id, full_name, phone, email, is_active)
VALUES (:tenant, 'مندوب تجريبي', '92222222', 'rep@example.test', true);
```
> ضعه **قبل** `customers` و`sales_invoices` إن كنت ستستخدم `sales_rep_id`.

### 3.1 `customers`
- إلزامي: `full_name`, `tenant_id`؛ `balance/opening_balance/total_purchases/total_paid` caches.

```sql
INSERT INTO customers (tenant_id, full_name, phone, balance, opening_balance, sales_rep_id)
VALUES (:tenant, 'عميل تجريبي', '90000000', 0, 0, :sales_rep);
```

### 3.2 `suppliers`
- إلزامي: `name`, `tenant_id`؛ `category_id ON DELETE SET NULL`.

```sql
INSERT INTO suppliers (tenant_id, name, phone, balance, opening_balance)
VALUES (:tenant, 'مورد تجريبي', '91111111', 0, 0);
```

---

## 4) المبيعات والمشتريات

### 4.1 `sales_invoices`
- إلزامي بلا default: `invoice_number` · `tenant_id`.
- **لا يوجد UNIQUE على `invoice_number`**، ولا CHECK على `status`.
- `paid/remaining/total` يديرها التطبيق (لا triggers).

```sql
INSERT INTO sales_invoices
  (invoice_number, tenant_id, customer_id, customer_name, sales_rep_id,
   subtotal, discount, tax, total, paid, remaining, status, date)
VALUES ('DEMO-S-0001', :tenant, :customer, 'عميل تجريبي', :sales_rep,
        100, 0, 5, 105, 105, 0, 'paid', CURRENT_DATE);
```

### 4.2 `sales_invoice_items`
- إلزامي: `invoice_id`, `quantity`؛ `invoice_id ON DELETE CASCADE`؛ `product_id/unit_id SET NULL`.

```sql
INSERT INTO sales_invoice_items
  (invoice_id, tenant_id, product_id, product_name, quantity, price,
   discount, total, unit_id, unit_name)
VALUES (:invoice, :tenant, :product, 'منتج تجريبي', 10, 10, 0, 100, :base_unit, 'قطعة');
```

### 4.3 `purchase_invoices` + `purchase_invoice_items`
- نفس بنية البيع لكن `supplier_id/supplier_name` و`items.cost`.

```sql
INSERT INTO purchase_invoices
  (invoice_number, tenant_id, supplier_id, supplier_name,
   subtotal, discount, tax, total, paid, remaining, status, date)
VALUES ('DEMO-P-0001', :tenant, :supplier, 'مورد تجريبي',
        60, 0, 3, 63, 63, 0, 'paid', CURRENT_DATE);

INSERT INTO purchase_invoice_items
  (invoice_id, tenant_id, product_id, product_name, quantity, cost,
   discount, total, unit_id, unit_name)
VALUES (:purchase, :tenant, :product, 'منتج تجريبي', 20, 3, 0, 60, :base_unit, 'قطعة');
```

### 4.4 `returns` + `return_items` (اختياري)
- إلزامي: `return_number`, `tenant_id`, `type` (default `sales_return`).
- لا UNIQUE على `return_number`؛ `invoice_id/purchase_invoice_id SET NULL`.

```sql
INSERT INTO returns
  (return_number, type, tenant_id, invoice_id, customer_id, customer_name,
   subtotal, discount, tax, total, reason, status, date)
VALUES ('DEMO-R-0001', 'sales_return', :tenant, :invoice, :customer, 'عميل تجريبي',
        10, 0, 0, 10, 'عيب صناعة', 'approved', CURRENT_DATE);

INSERT INTO return_items
  (return_id, tenant_id, product_id, product_name, quantity, price, total, unit_id, reason)
VALUES (:return, :tenant, :product, 'منتج تجريبي', 1, 10, 10, :base_unit, 'عيب');
```

### 4.5 `ledger_entries`
- إلزامي: `tenant_id`, `account_type`, `entry_type`.
- **`account_id` بلا FK** (uuid حر)؛ `period_id SET NULL`؛ `metadata` jsonb default `{}`.

```sql
INSERT INTO ledger_entries
  (tenant_id, account_id, account_type, entry_type, reference_id, reference_number,
   debit, credit, description, entry_date, metadata)
VALUES (:tenant, :customer, 'customer', 'invoice', :invoice, 'DEMO-S-0001',
        105, 0, 'فاتورة بيع تجريبية', CURRENT_DATE, '{"demo":true}'::jsonb);
```

---

## 5) المصروفات

### 5.1 `operating_expenses`
- إلزامي: `tenant_id`, `name`؛ **UNIQUE `(tenant_id, name)`**.

```sql
INSERT INTO operating_expenses (tenant_id, name, color)
VALUES (:tenant, 'إيجار', '#e74c3c');
```

### 5.2 `operating_expense_entries`
- إلزامي: `tenant_id`, `description`, `amount`, `paid_amount`, `entry_type`.
- `entry_type` CHECK: `salary | rent | utility | maintenance | other`.
- `remaining` و`payment_status` **GENERATED — لا تُدرج**.
- `expense_id ON DELETE SET NULL`، `ledger_entry_id SET NULL`.

```sql
INSERT INTO operating_expense_entries
  (tenant_id, expense_id, entry_type, description, amount, paid_amount,
   expense_date, payment_method)
VALUES (:tenant, :expense, 'rent', 'إيجار شهر تجريبي', 100, 100, CURRENT_DATE, 'cash');
```

---

## 6) الخزينة

### 6.1 `treasury_accounts`
- إلزامي: `tenant_id`, `name`؛ CHECK `type IN (cash,bank,wallet)`.
- `current_balance` **cache** لا يحدّثه أي trigger.

```sql
INSERT INTO treasury_accounts
  (tenant_id, name, type, opening_balance, current_balance, min_balance, created_by)
VALUES (:tenant, 'الصندوق الرئيسي', 'cash', 1000, 1000, 0, :user);
```

### 6.2 `treasury_transactions`
- إلزامي: `tenant_id`, `account_id`, `voucher_no`, `type`, `amount`.
- CHECKs: `type IN (receipt,payment)` · `amount > 0` · `method IN (cash,card,transfer,cheque)` · `party_type IN (customer,supplier,employee,other)` · `status IN (posted,void)`.
- **UNIQUE:** `(tenant_id, type, voucher_no)` و`(tenant_id, source_type, source_id, source_key) WHERE source_type IS NOT NULL`.
- `account_id ON DELETE RESTRICT`، `created_by → users` (NO ACTION).
- الترقيم في التطبيق: `nextVoucherNo` = **MAX+1** بصيغة `RCV-00001` / `PAY-00001`.

```sql
INSERT INTO treasury_transactions
  (tenant_id, account_id, voucher_no, type, amount, method,
   party_type, party_id, party_name, reference, description,
   txn_date, source_type, source_id, source_key, created_by)
VALUES (:tenant, :account, 'RCV-00001', 'receipt', 105, 'cash',
        'customer', :customer, 'عميل تجريبي', 'DEMO-S-0001', 'تحصيل فاتورة',
        CURRENT_DATE, 'sales_invoice', :invoice, 'payment', :user);
```

### 6.3 `cash_shifts`
- إلزامي: `tenant_id`, `account_id`؛ CHECK status open/closed.
- **UNIQUE** `(tenant_id, account_id) WHERE status='open'` (وردية واحدة).

```sql
INSERT INTO cash_shifts (tenant_id, account_id, user_id, opening_balance, status)
VALUES (:tenant, :account, :user, 1000, 'open');
```

### 6.4 `cash_counts`
- إلزامي: `tenant_id`, `account_id`, `book_balance`, `actual_balance`, `difference` (تُحسب تطبيقيًا).

```sql
INSERT INTO cash_counts
  (tenant_id, account_id, book_balance, actual_balance, difference, reason, counted_by)
VALUES (:tenant, :account, 1000, 995, -5, 'فرق جرد تجريبي', :user);
```

### 6.5 `treasury_transfers`
- إلزامي: `tenant_id`, `from_account_id`, `to_account_id`, `amount`؛ CHECK `from <> to`؛ amount > 0.
- FK accounts `ON DELETE RESTRICT`.
- يجب أيضًا إنشاء سندَي خزينة (out/in) وتحديث الرصيدين يدويًا.

```sql
INSERT INTO treasury_transfers
  (tenant_id, from_account_id, to_account_id, amount, note, created_by)
VALUES (:tenant, :account_a, :account_b, 100, 'تحويل تجريبي', :user);
```

---

## 7) اختياري

### 7.1 `loyalty_points`
- إلزامي: `tenant_id`, `customer_id`؛ UNIQUE `(tenant_id, customer_id)`؛ CHECK tier/غير سالب.

```sql
INSERT INTO loyalty_points
  (tenant_id, customer_id, points, total_points_earned, tier)
VALUES (:tenant, :customer, 10, 10, 'bronze');
```

### 7.2 `loyalty_transactions`
- إلزامي: `tenant_id`, `customer_id`, `type`, `points`؛ UNIQUE `(tenant_id, invoice_id) WHERE type='earn'`.

```sql
INSERT INTO loyalty_transactions
  (tenant_id, customer_id, type, points, source, invoice_id, invoice_number, description)
VALUES (:tenant, :customer, 'earn', 10, 'purchase', :invoice, 'DEMO-S-0001', 'نقاط تجريبية');
```

### 7.3 `notifications`
- إلزامي: `title`؛ `user_id/tenant_id` nullable (CASCADE على الحذف).

```sql
INSERT INTO notifications (tenant_id, user_id, title, message, type, link)
VALUES (:tenant, :user, 'مرحبًا بك', 'هذه بيانات تجريبية', 'info', '/store/dashboard');
```

---

## 8) `is_demo` — غير موجود (اقتراح migration)

أبسط وأأمن: وسم على مستوى المحل + جدول تتبّع.

```sql
BEGIN;
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_tenants_demo ON public.tenants (is_demo) WHERE is_demo;

CREATE TABLE IF NOT EXISTS public.demo_seeds (
  tenant_id  uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  seeded_by  uuid REFERENCES public.users(id),
  seeded_at  timestamptz NOT NULL DEFAULT now(),
  version    text
);
COMMIT;
```
> حذف المحل (`DELETE FROM tenants WHERE is_demo`) يحذف كل بيانات العرض عبر CASCADE (عدا الجداول بـRESTRICT مثل `stock.unit` عند حذف وحدة منفردة).

---

## 9) ترتيب الإدخال (FK)

```
(organizations اختياري)
 → tenants
 → users + settings
 → units
 → categories → companies
 → products
 → product_units
 → inventory_log (opening)
 → stock
 → sales_reps
 → customers + suppliers
 → sales_invoices → sales_invoice_items
 → purchase_invoices → purchase_invoice_items
 → returns → return_items
 → ledger_entries
 → operating_expenses → operating_expense_entries
 → treasury_accounts → cash_shifts / cash_counts / treasury_transfers
 → treasury_transactions
 → loyalty_points → loyalty_transactions
 → notifications
```

---

## 10) أخطاء شائعة تُفشل الزرع

| الخطأ | السبب |
|---|---|
| `users_id_not_null` | `users.id` بلا default — مرّر uuid |
| `duplicate key users_email_key` | بريد مكرر (حتى بين محلات) |
| `FORBIDDEN: cannot create a user with equal or higher role` | الزرع بجلسة JWT لدور أدنى؛ استخدم owner |
| `duplicate key product_units_tenant_product_unit_key` | نفس (منتج، وحدة) مرتين |
| `duplicate key stock_tenant_product_unit_unique` | استخدم `ON CONFLICT` |
| `chk_stock_quantity_positive` | كمية سالبة |
| `duplicate key units_one_base_per_tenant` | أكثر من وحدة أساس |
| `duplicate key uq_treasury_voucher` | نفس `(tenant,type,voucher_no)` |
| `duplicate key uq_treasury_source` | نفس المصدر/المفتاح مرتين |
| `duplicate key uq_cash_shift_open_account` | ورديتان مفتوحتان لنفس الصندوق |
| `chk_expense_entry_type` | نوع مصروف خارج القائمة |
| `cannot insert a non-DEFAULT value into column "remaining"/"payment_status"` | أعمدة GENERATED |
| `update or delete on table "treasury_accounts" violates FK ... RESTRICT` | حذف صندوق له سندات |
| `tenant_name_locked` | محاولة UPDATE لاسم المحل بجلسة غير مطوّر/مالك |

---

## 11) إجابات الأسئلة المحددة

1. **أين كمية المخزون الحقيقية؟**
   `inventory_log.SUM(base_quantity)` (بوحدة الأساس) هو المرجع. `stock.quantity` و`product_units.quantity` **كاش مشتق** لكل وحدة (`base / factor`). ازرع الاثنين + قيد `opening`.

2. **معامل التحويل؟**
   `product_units.conversion_factor` أولًا (NOT NULL DEFAULT 1)، ثم `units.conversion_factor`، ثم 1 — حسب `factorOf` في `src/helpers/unitConversion.js`.

3. **ترقيم السندات/الفواتير؟**
   - الفواتير والمرتجعات: **يرسلها العميل** (`invoice_number` / `return_number` مطلوبة، بلا UNIQUE في القاعدة).
   - الخزينة: `MAX+1` بصيغة `RCV-`/`PAY-` + UNIQUE `(tenant,type,voucher_no)`.
   - المصروفات: بلا ترقيم.
   - لا sequences لأي منها.

4. **`is_demo`؟**
   غير موجود إطلاقًا. أضفه بـmigration (§8) — يفضّل على `tenants` + جدول `demo_seeds`.

5. **ما يُحدَّث بـtriggers؟**
   لا شيء من الأرصدة. فقط: `treasury_accounts.updated_at`, قفل اسم المحل, وحماية كتابة المستخدمين.

6. **قيود تمنع الحذف/إعادة التعيين؟**
   `stock.unit_id RESTRICT` · `treasury_transactions.account_id RESTRICT` · `cash_shifts/cash_counts/treasury_transfers.*account_id RESTRICT`. حذف **المحل** يتسلسل (CASCADE) لمعظم الجداول ويتجاوز RESTRICT لأن السندات تُحذف أيضًا بالـCASCADE من `tenant_id`.

7. **هوية المستخدم التجريبي؟**
   مستخدم واحد `store_admin` كافٍ (BYPASS_ROLES في الصلاحيات). أضف اختياريًا `cashier`/`accountant`. كلهم بنفس `tenant_id`، `invite_status='accepted'`, `is_active=true`.

8. **جداول تحليلات تتأثر؟**
   لا جداول تجميعية؛ التقارير (`/api/reports/*`, ledger, dashboard) تقرأ الفواتير/القيود/المخزون مباشرة ⇒ ستظهر بيانات العرض فورًا. `audit_log` سيسجّل أي عمليات عبر API.

9. **Endpoint للزرع؟**
   غير موجود. المقترح: `POST /api/trial/seed` (developer فقط، أو مرة واحدة لكل trial tenant) يستدعي دالة seed تعمل بمعاملة واحدة، أو سكربت `scripts/seed-demo.js`.

10. **تعطيل audit/notifications؟**
    الزرع المباشر بـSQL **لا ينتج** audit ولا notifications (كلاهما داخل طبقة HTTP/الخدمات). الزرع عبر API سيُنشئ audit rows (احذفها بـ`WHERE tenant_id=:tenant`) وقد يرسل إشعارات مخزون عند الحركات.

---

## 12) نموذج Seed كامل (اختصار)

```sql
BEGIN;
-- :tenant :user :category :company :product :base_unit :carton_unit
-- :customer :supplier :invoice :purchase :return :expense :account :account2

INSERT INTO tenants (name, email, subscription_plan, subscription_status, is_active)
VALUES ('متجر تجريبي', 'demo@example.test', 'trial', 'active', true);

-- ثم بالترتيب الموضح في §9 باستخدام المعرّفات الناتجة (RETURNING id)
COMMIT;
```

> للتنفيذ الفعلي استخدم `scripts/seed-demo.js` بمعاملة واحدة + `ON CONFLICT DO NOTHING` + حذف آمن عند الفشل.
