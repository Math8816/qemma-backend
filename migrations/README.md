# مجلد الترحيلات (migrations) — المرجع النهائي

هذا المجلد يحتوي **مخطط قاعدة البيانات النهائي** مقسّمًا إلى ثلاثة ملفات مرجعية فقط،
بالإضافة إلى أرشيف الترحيلات التاريخية.

## البنية

```
migrations/
├── 000_1_tables.sql       # الأدوار · schemas · extensions · الجداول (49 جدولًا)
├── 000_2_functions.sql    # الدوال · المشغّلات · RLS · السياسات · الصلاحيات
├── 000_3_constraints.sql  # المفاتيح الأساسية/الأجنبية · القيود · الفهارس
├── 001_perf_indexes.sql   # فهارس أداء موجّهة (تقارير · لوحة · إشعارات · مرتجعات)
├── 002_branch_creation_rls.sql  # سماح owner/org_admin بإنشاء فرع (tenant + branch)
├── 003_contact_egypt.sql        # بيانات الاتصال: مصر
├── 004_currency_egp.sql         # العملة الافتراضية EGP + أسعار الباقات بالجنيه
├── 005_unit_factor_sync.sql     # مزامنة معامل التحويل من units + إعادة حساب الكميات والمخزون
├── 006_invoice_percent_fields.sql # أعمدة discount_percent/tax_percent للفواتير + backfill
├── 007_regions.sql              # جدول المناطق + customers.region_id + RLS/grants
├── 008_customer_credit_limit.sql # حد الائتمان للعميل + CHECK غير سالب
├── 009_backup_scope_platform.sql # السماح بنطاق platform في backups.scope_type
├── 011_trial_user_mirror.sql    # صف users مرآة لكل trial_signups قديم + backfill
├── 012_analytics_visits.sql     # جدول analytics_visits (إحصاءات فتح الشاشات/الوقت)
├── 013_analytics_visits_grants.sql # صلاحيات qemma_app/service_role على الجدول والتسلسل
├── 014_trial_cleanup_links.sql   # ربط سجلات التجربة القديمة + CASCADE لحذفها مع المحل
├── 015_organization_contact_fields.sql # إضافة هاتف وعنوان للسلاسل
├── 016_drop_tenant_subdomain.sql   # حذف عمود tenants.subdomain غير المستخدم
├── 017_pharmacy_foundation.sql     # تأسيس الصيدلية: التفعيل + الجداول + RLS
├── 018_organization_pharmacy_flag.sql # تفعيل الصيدلية على مستوى السلسلة
├── 019_return_batch_fields.sql      # batch_number/expiry_date لبنود المرتجعات + فهرس
├── 020_drug_catalog.sql             # كتالوج الأدوية المصري (eg-drugs) للقراءة فقط
├── 021_drug_catalog_readonly.sql    # إبقاء الكتالوج للقراءة فقط لأدوار التطبيق
├── 022_drug_catalog_product_fields.sql # ربط الدواء بالكتالوج + عربي/إنجليزي/فئة/استخدامات
├── 023_product_unit_base.sql # وحدة أساس لكل منتج + حذف تريغرز المعامل المشترك + لقطات تحويل الفواتير
├── 024_default_base_unit.sql # السماح بتبديل وحدة الأساس قبل الحركات + تعيين الوحدة الافتراضية
├── 025_erp_profit_costing.sql # تكلفة متوسط مرجح بوحدة الأساس + حفظ COGS/الربح للفواتير والمرتجعات
├── 026_document_number_uniqueness.sql # تفرد أرقام الفواتير والمرتجعات لكل محل
├── 027_backfill_ledger_tax.sql # تعبئة الضريبة والصافي في القيود التاريخية
├── 028_allow_product_unit_cascade.sql # السماح بحذف product_units بالتتابع مع حذف المحل/المنظمة/المنتج
├── 029_session_security.sql     # user_sessions + ربط refresh_tokens بالجلسة + login_attempts
├── 030_r2_backup_storage.sql    # أعمدة تخزين النسخ على R2/S3 + فهارس
├── README.md
└── history/               # الترحيلات القديمة 000…024 (للأرشيف فقط — لا تُنفَّذ)
```

| الملف | المحتوى |
|---|---|
| `000_1_tables.sql` | إنشاء الأدوار `anon/authenticated/service_role/qemma_app` (NOLOGIN) · مخططات `public/auth/storage` · الامتدادات · جميع الجداول |
| `000_2_functions.sql` | 15 دالة · 3 مشغّلات · تفعيل RLS (41 جدولًا) · 60 سياسة · 196 صلاحية |
| `000_3_constraints.sql` | `PRIMARY KEY` · `UNIQUE` · `CHECK` · `FOREIGN KEY` · الفهارس (93) |
| `001_perf_indexes.sql` | 10 فهارس أداء موجّهة للجداول الأكبر (تقارير · لوحة تحكم · إشعارات · مرتجعات · مشتريات · تسجيل تجريبي) + حذف `idx_notifications_user` لصالح الفهرس المركّب |
| `002_branch_creation_rls.sql` | تحديث سياستي `tenants_insert` و`organizations_update` للسماح لـ owner/org_admin بإنشاء فرع وتحديث مؤسسته |
| `003_contact_egypt.sql` | تحديث بيانات الاتصال المحفوظة إلى مصر (`contactPhone/Whatsapp/Address`) |
| `004_currency_egp.sql` | العملة الافتراضية `EGP` + أسعار الباقات بالجنيه |
| `005_unit_factor_sync.sql` | `units.conversion_factor` مصدر الحقيقة · إعادة حساب الكميات المشتقة و`stock` · مشغّلات مزامنة عند تغيير الوحدة/المعامل + فهرس `product_units(unit_id, tenant_id)` |
| `006_invoice_percent_fields.sql` | إضافة `discount_percent` و`tax_percent` إلى `sales_invoices` و`purchase_invoices` + backfill للمبالغ القديمة |
| `007_regions.sql` | جدول `regions` (نطاق tenant/organization) + `customers.region_id` (FK SET NULL) + فهارس + RLS + صلاحيات `qemma_app` |
| `008_customer_credit_limit.sql` | `customers.credit_limit numeric` مع CHECK: إما NULL أو ≥ 0 |
| `009_backup_scope_platform.sql` | تحديث `backups_scope_type_check` ليشمل `platform` |
| `011_trial_user_mirror.sql` | إنشاء صف `users` مرآة (`role = trial_store_admin`) لكل صف `trial_signups` قديم لا يملك صفًا مطابقًا (مع تجنّب التكرار حسب id/email) |
| `012_analytics_visits.sql` | إنشاء `analytics_visits` (إحصاءات يومية للشاشات) + قيد النطاق + فريد `NULLS NOT DISTINCT` + فهرس التاريخ |
| `013_analytics_visits_grants.sql` | منح `SELECT/INSERT/UPDATE/DELETE` على `analytics_visits` واستخدام التسلسل لـ`qemma_app` و`service_role` |
| `014_trial_cleanup_links.sql` | ربط `trial_signups` القديمة بالمتجر حسب تطابق البريد الفريد + ربط صف `users` المرآة + تغيير FK إلى `ON DELETE CASCADE` |
| `014_trial_cleanup_links.sql` | ربط `trial_signups` وصفوف `users` المرآة القديمة بالمحل عبر البريد، وتحويل FK إلى `ON DELETE CASCADE` لضمان حذفها مع المحل |
| `015_organization_contact_fields.sql` | إضافة عمودي `phone` و`address` إلى جدول `organizations` لدعم بيانات التواصل في إدارة السلاسل |
| `016_drop_tenant_subdomain.sql` | حذف عمود `tenants.subdomain` القديم (لا مراجع له في الكود الحالي) |
| `017_pharmacy_foundation.sql` | إضافة `tenants.pharmacy_enabled` وجداول `pharmacy_product_details` و`product_batches` و`active_ingredients` و`inventory_batch_allocations` و`inventory_log.batch_id` مع RLS والصلاحيات |
| `018_organization_pharmacy_flag.sql` | إضافة `organizations.pharmacy_enabled` لتفعيل الصيدلية على مستوى سلسلة الصيدليات |
| `019_return_batch_fields.sql` | إضافة `batch_number` و`expiry_date` إلى `return_items` + فهرس الـbatches |
| `020_drug_catalog.sql` | إنشاء `drug_catalog` (بيانات eg-drugs — رخصة CC BY 4.0) + فهارس بحث + RLS قراءة فقط |
| `021_drug_catalog_readonly.sql` | إلغاء صلاحيات الكتابة على `drug_catalog` ومنح SELECT لأدوار التطبيق |
| `022_drug_catalog_product_fields.sql` | إضافة `catalog_id` و`arabic_name` و`english_name` و`catalog_class` و`uses` إلى `pharmacy_product_details` + قيود وفهارس |
| `023_product_unit_base.sql` | `product_units.is_base` (وحدة أساس لكل منتج) + حذف تريغرز مزامنة المعامل المشترك + قيود حماية + أعمدة لقطة التحويل في بنود الفواتير والمرتجعات |
| `024_default_base_unit.sql` | تحديث Trigger للسماح بتبديل وحدة الأساس عبر معاملة موثوقة قبل الحركات + تعيين `default_unit_id` للمحلات ذات القالب النشط الوحيد |
| `025_erp_profit_costing.sql` | تكلفة متوسط مرجح لكل منتج بوحدة الأساس + تكلفة وحدة الأساس في حركات المخزون + حفظ COGS والربح في الفواتير والمرتجعات + ترحيل البيانات التاريخية |
| `026_document_number_uniqueness.sql` | فرض تفرد أرقام فواتير البيع/الشراء والمرتجعات لكل محل بعد التحقق من عدم وجود تكرار تاريخي |
| `027_backfill_ledger_tax.sql` | تعبئة `tax_amount` و`tax_rate` و`subtotal` للقيود التاريخية من الفواتير والمرتجعات، مع عكس الإشارة للقيود العكسية |
| `028_allow_product_unit_cascade.sql` | تحديث `guard_product_unit_changes` للسماح بحذف `product_units` عند حذف المحل/المنظمة/المنتج (ON DELETE CASCADE) مع بقاء منع حذف وحدة الأساس المباشر |
| `029_session_security.sql` | إنشاء `user_sessions` (سجل جلسات الخادم) + `refresh_tokens.session_id` (ربط الجلسة) + `login_attempts` (قفل محاولات الدخول) مع الفهارس والقيود |
| `030_r2_backup_storage.sql` | إضافة `storage_backend` و`storage_bucket` و`storage_key` إلى `backups` + فهرسي التخزين والنطاق |

> **سبب الترتيب:** بعض الفهارس/القيود تستدعي دوالًا (مثل `get_year_month(date)`)،
> لذلك تُنفَّذ الدوال قبل القيود: `000_1` ← `000_2` ← `000_3`.

> ملفات `000_*` هي **الأساس (Baseline)**. لا تُعَدّل توافقها مع التاريخ القديم —
> أي تغيير مستقبلي يُضاف كملف جديد `001_...` ثم `002_...`.

## التطبيق

```bash
# قاعدة محلية
npm run migrate

# قاعدة منشورة (Neon)
DATABASE_URL="postgres://..." npm run migrate
```

المشغّل `scripts/apply-migrations.js`:

- يسجّل كل ملف في `schema_migrations` بعد نجاحه.
- **قاعدة جديدة**: يُنفّذ `000_1` ثم `000_2` ثم `000_3` بالترتيب.
- **قاعدة قائمة** (تحتوي `public.users`): يعتبر جميع ملفات `000_*` مطبّقة ويتجاوزها
  دون أي تغيير في البنية، ثم ينفّذ فقط أي ملفات `001_...` لاحقة.
- أرشيف `history/` لا يُقرأ أصلًا (المشغّل يفحص أعلى المجلد فقط).

## إعادة توليد المرجع من قاعدة (مثلًا Neon)

```bash
DATABASE_URL="postgres://..." node scripts/dump-schema.js tmp-schema.sql
node scripts/split-schema.js tmp-schema.sql migrations
```

- `dump-schema.js` يقرأ كتالوج PostgreSQL مباشرةً (لا `pg_dump`) لتفادي اختلاف
  إصدارات 16/18، ويشمل: الجداول · القيود · الفهارس · الدوال · المشغّلات ·
  RLS · السياسات · الصلاحيات.
- `split-schema.js` يقسم المخرج إلى الملفات الثلاثة أعلاه.
- ⚠️ إعادة التوليد تمسح تعديلات اليد على الملفات الثلاثة — نفّذها فقط عند الحاجة.

## ملاحظات مهمة

1. **كلمات المرور ليست هنا**: الأدوار تُنشأ `NOLOGIN`. لتفعيل دور التطبيق:
   ```bash
   node scripts/provision-db-role.js
   ```
2. `schema_migrations` تحتفظ بالتاريخ القديم (000…024) بجانب أسماء `000_*` الجديدة.
3. `history/` نسخة مرجعية كاملة من الترحيلات القديمة للرجوع عند الحاجة.
4. تفاصيل الأعمدة والقيود لكل جدول موجودة في `000_1_tables.sql` و`000_3_constraints.sql`.
