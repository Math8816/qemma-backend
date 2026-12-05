# دليل الأمان والاستجابة — Qemma Backend

هذا الملف يجمع الإجراءات التي تحتاج صلاحيات خارجية (GitHub / Render / Neon)
ولا يمكن تنفيذها من داخل المستودع.

---

## 1) تدوير الأسرار المكشوفة (C1) — أولوية عالية

الأسرار التالية ظهرت في تاريخ git (commit `efe0369`) وفي محادثة الفحص:

| السر | المكان | الإجراء |
|---|---|---|
| `JWT_SECRET` (تطوير) | `.env` المحلي | تدوير + إبطال الجلسات |
| `DB_PASSWORD` (محلي) | `.env` المحلي | تغيير كلمة مرور `postgres` محليًا |
| `DATABASE_URL` (Neon) | متغير Render + المحادثة | إعادة تعيين كلمة مرور `neondb_owner` |
| `RESEND_API_KEY` | `.env` + Render | إعادة توليد المفتاح |

### الخطوات

```bash
# 1) تدوير سر JWT للتطوير
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# ضع القيمة الجديدة في .env ثم:
node -e "require('dotenv').config();const{Client}=require('pg');const c=new Client({host:process.env.DB_HOST,port:+process.env.DB_PORT,user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME});c.connect().then(()=>c.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL')).then(r=>{console.log('revoked',r.rowCount);return c.end()})"

# 2) تدوير كلمة مرور Neon من لوحة التحكم، ثم تحديث DATABASE_URL في Render
# 3) تدوير مفتاح Resend من لوحته، ثم تحديث متغير البيئة
```

### تطهير تاريخ git

> ⚠️ عملية كتابة تاريخ + force-push. نفّذها بعد التدوير فقط، وبعد أخذ نسخة احتياطية.

```bash
# نسخة احتياطية كاملة أولًا
git clone --mirror https://github.com/Math8816/qemma-backend.git qemma-backup.git

# باستخدام git-filter-repo (يُثبَّت: pip install git-filter-repo)
git filter-repo --path .env --invert-paths --force
git push --force --all
git push --force --tags
```

ثم:
1. أبلغ GitHub Support لإبطال الكاش/الفروع المتفرعة.
2. تأكد من عدم وجود نسخ Fork للمستودع.
3. أضف `gitleaks` كفحص حاجز في CI بعد التطهير.

---

## 2) ترحيلات قاعدة البيانات

```bash
# محليًا
npm run migrate

# على القاعدة المنشورة (Neon)
DATABASE_URL="postgres://..." npm run migrate

# التحقق من ضوابط الصلاحيات
npm run verify:security
```

الترحيلات idempotent، وتُسجَّل في جدول `schema_migrations`.

- `000_baseline_schema.sql`: المخطط الكامل (44 جدولًا، 50 سياسة، 12 دالة، فهارس، صلاحيات).
- على قاعدة قائمة: يعتمد المشغّل `000` تلقائيًا ويتجاوزه.
- إعادة التوليد: `DATABASE_URL="..." node scripts/dump-schema.js migrations/000_baseline_schema.sql`
- التفاصيل: `migrations/README.md`.

⚠️ **`search_path`:** واجهة Neon المجمّعة قد تُرجع `search_path` فارغًا؛
التطبيق والسكربتات تضبطه صراحةً على كل اتصال.

---

## 2.1) أدوار قاعدة البيانات (qemma_app)

الترحيل `003_db_roles.sql` ينشئ دورًا محدودًا `qemma_app`:
- `rolsuper = false` و`rolbypassrls = false`
- صلاحيات DML على جداول `public` فقط + تسلسلات + دوال
- عضو في `authenticated` ليستطيع `SET LOCAL role` وتفعيل RLS

```bash
# 1) إنشاء الدور والصلاحيات (idempotent)
npm run migrate                                  # محليًا
DATABASE_URL="postgres://..." npm run migrate    # منشورًا

# 2) ضبط كلمة مرور الدور
APP_DB_PASSWORD="<16+ حرفًا>" npm run db:role
DATABASE_URL="postgres://..." APP_DB_PASSWORD="..." npm run db:role

# 3) التحقق أن الدور محدود وأن RLS مفعّلة عليه
DB_APP_USER=qemma_app DB_APP_PASSWORD="..." npm run db:check
```

⚠️ **مهم:** الدور موجود وجاهز، والتطبيق يدعم العمل عليه بالكامل (المرحلة الثانية)،
لكن التفعيل يحتاج ضبط المتغيرات أدناه. بدونها يبقى الاتصال بالدور المالك.

---

## 2.2) تفعيل الاتصال بالدور المحدود (المرحلة الثانية)

الكود يدعم الوضعين تلقائيًا: وجود `DB_APP_USER` يفعّل الاتصال المحدود.
**محليًا: مُفعَّل الآن** في `.env` (يُطبع عند الإقلاع `DB pool role: qemma_app (limited)`).

### على البيئة المنشورة — بالترتيب الإلزامي

```bash
# 1) كلمة مرور الدور على Neon أولًا
DATABASE_URL="postgres://..." APP_DB_PASSWORD="<قوية>" npm run db:role

# 2) متغيرات Render
DB_APP_USER=qemma_app
DB_APP_PASSWORD=<نفس الكلمة>

# 3) إعادة النشر
```

⚠️ إضافة المتغيرات قبل ضبط كلمة المرور تجعل الاتصال يفشل.

### التحقق

```bash
DB_APP_USER=qemma_app DB_APP_PASSWORD="..." npm run db:check
```

### كيف يعمل التفعيل

| المسار | السلوك |
|---|---|
| استعلامات `pool.query` داخل طلب مستخدم | معاملة قصيرة + `set_config('request.jwt.claim.sub')` → RLS تلقائيًا |
| استعلامات `pool.connect` (المعاملات) | تُضبط الهوية تلقائيًا بعد `BEGIN` |
| `queryAsUser` | تتصل بالدور المحدود مباشرة (RLS أصلًا) |
| تسجيل الدخول/التسجيل/الاسترداد/الدعوات | pool مميز (`db-service`) لأنها تسبق المصادقة |
| مهام بلا سياق مستخدم | تعمل بلا RLS (نتائج فارغة إن كان الجدول محميًا) |

### ملاحظات

- **الأداء:** كل استعلام صار معاملة قصيرة (≈4 رحلات إضافية). على Neon قد يزيد الزمن
  قليلًا؛ يمكن لاحقًا تجميع الاستعلامات أو استخدام اتصال لكل طلب.
- **للتراجع الفوري:** احذف `DB_APP_USER` (وأعد التشغيل) — يعود الاتصال المالك.
- **التحقق النهائي:** 16/16 على الدور المحدود + 8/8 على التفعيل التلقائي.

---

## 3) الحالة الحالية للثغرات

| البند | الحالة |
|---|---|
| C1 تدوير الأسرار وتطهير التاريخ | ⏳ يحتاج صلاحيات خارجية |
| C2 تصعيد الصلاحيات | ✅ مغلق (كود + trigger) |
| C3 كلمة مرور التجربة الثابتة | 🟡 قرار منتج مقبول (نسخة تجريبية فقط) + حد 20/ساعة |
| C4 تعريض التخزين والنسخ | ✅ مغلق (كود منشور) |
| C5 Path traversal | ✅ مغلق |
| C6 حقن أسماء الأعمدة | ✅ مغلق |
| C7 استعادة النسخ | ✅ ذرّية + تأكيد + تحقق ملكية |
| C8 الدقة المالية | ✅ إجماليات على الخادم + 3 خانات |
| C9 استرداد كلمة المرور | ✅ crypto + hash + بريد + Rate Limit |
| الاختبارات وCI | ✅ 49 وحدة (منها محاسبة/مخزون) + 23 تكامل + GitHub Actions |
| غلاف أخطاء موحّد + request_id | ✅ مفعّل لكل ردود 5xx |
| دور DB محدود (`qemma_app`) | 🟡 مُفعّل محليًا — ينقص تفعيل Render |
| اعتماديات الإنتاج | ✅ 4 متوسطة (Sentry/glob) — 0 عالية |

### متبقٍ معروف

- تدوير الأسرار وتطهير تاريخ git (بيد المالك).
- تفعيل `DB_APP_USER` على Neon/Render.
- ثغرات Cypress (أدوات تطوير فقط): 3 حرجة + 1 عالية.
- اختبارات وحدات لمنطق المحاسبة/المخزون المعقّد.

