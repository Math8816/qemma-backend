# مجلد الترحيلات (migrations)

يحتوي هذا المجلد على المخطط الكامل لقاعدة البيانات بصيغة SQL، مرتبًا حسب التطبيق.

| الملف | الوصف | الحالة |
|---|---|---|
| `000_baseline_schema.sql` | **الأساس**: كل المخطط النهائي الموجود على Neon (جداول، قيود، فهارس، دوال، مشغّلات، RLS، سياسات، صلاحيات) | مُطبَّق على Neon |
| `001_security_hardening.sql` | حارس صلاحيات `users` (trigger + دوال) | مُطبَّق |
| `002_users_tenant_scope.sql` | توسيع سياسات `users` لنطاق الفرع | مُطبَّق |
| `003_db_roles.sql` | دور التطبيق المحدود `qemma_app` + صلاحياته | مُطبَّق |
| `004_storage_grants.sql` | صلاحيات `qemma_app` على مخطط `storage` | مُطبَّق |
| `005_audit_log_rls.sql` | تفعيل RLS على `audit_log` | مُطبَّق |

---

## التطبيق

```bash
# قاعدة جديدة (ينشئ كل شيء بالترتيب)
npm run migrate

# قاعدة منشورة (Neon)
DATABASE_URL="postgres://..." npm run migrate
```

المشغّل `scripts/apply-migrations.js`:
- يسجّل كل ملف في `schema_migrations` بعد نجاحه.
- **يتعامل مع القواعد القائمة**: إن وُجدت `public.users` ولم يُسجَّل `000`،
  يعتمده كـ«مُطبَّق» ويتجاوزه (حتى لا يحاول إنشاء جداول موجودة).

---

## إعادة توليد الأساس من Neon

```bash
DATABASE_URL="postgres://..." node scripts/dump-schema.js migrations/000_baseline_schema.sql
```

السكربت يقرأ كتالوج PostgreSQL مباشرة (`pg_class`, `pg_attribute`, `pg_constraint`,
`pg_proc`, `pg_policies`...) وليس `pg_dump`، لأن خادم Neon إصدار 18 و`pg_dump`
المثبّت محليًا إصدار 16 يرفض الاتصال بخادم أحدث.

**ما يشمله الملف:** المخططات (`public`, `auth`, `storage`)، الامتدادات، الجداول،
الأعمدة المحسوبة، القيود (PK/FK/Unique/Check)، الفهارس، الدوال (12 دالة تطبيقية)،
المشغّلات، تفعيل RLS، 50 سياسة، وصلاحيات الأدوار.

**ما لا يشمله:** البيانات (data) — الملف مخطط فقط، وكلمات مرور الأدوار.

---

## ملاحظات مهمة

1. **`search_path`**: واجهة Neon المجمّعة (`-pooler`) قد تُرجع `search_path` فارغًا.
   لذلك:
   - سكربتات الترحيل تضبط `SET search_path TO public, auth, storage` بعد الاتصال.
   - التطبيق يضبطه على كل اتصال جديد (`db.js`, `db-service.js`, `db-rls.js`).
2. **الأدوار**: الملف ينشئ `anon`, `authenticated`, `service_role`, `qemma_app`
   إن لم تكن موجودة (NOLOGIN).
3. **كلمة مرور `qemma_app`** لا تُحفظ هنا — تُضبط يدويًا:
   ```bash
   DATABASE_URL="..." APP_DB_PASSWORD="..." npm run db:role
   ```
4. **التحقق من المخطط**: طُبّق الملف على قاعدة PostgreSQL 16 فارغة وطابق
   الأصل: 45 جدولًا، 107 مفتاحًا أساسيًا، 112 مفتاحًا أجنبيًا، 111 فهرسًا،
   50 سياسة، 36 جدولًا بـRLS، مشغّل واحد، وعمودان محسوبان.
