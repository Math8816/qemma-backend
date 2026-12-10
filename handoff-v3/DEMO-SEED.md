# 🎬 البيانات التجريبية — دليل التسليم

> يتبع مخطط Neon الفعلي (`demo-seed-schema.md`).
> الهدف: تجربة كاملة (منتجات · فواتير · خزينة · مصروفات) داخل **tenant تجريبي** فقط.

---

## 1) الملفات
| الملف | الدور |
|---|---|
| `migrations/022_demo_seed.sql` | `tenants.is_demo` + جدول `demo_seeds` |
| `services/demoSeed.js` | دالة الزرع/الحذف (معاملة واحدة) |
| `services/seed-demo.js` | CLI للاختبار |

---

## 2) الترحيل
```bash
psql "$DATABASE_URL" -f backend-patches/migrations/022_demo_seed.sql
```

---

## 3) الزرع (CLI)
```bash
DATABASE_URL=... node services/seed-demo.js --tenant <TENANT_UUID> --user <USER_UUID>
```
- idempotent: إذا وُجد `demo_seeds` لن يُكرر.
- إعادة تعيين كاملة:
```bash
DATABASE_URL=... node services/seed-demo.js --tenant <TENANT_UUID> --user <USER_UUID> --reset
```
> `--reset` يحذف المتجر بالكامل (CASCADE) — فقط إن كان `is_demo = true`.

---

## 4) Endpoint (منفّذ في `routes/trials.js`)
| Method | المسار | الوظيفة |
|---|---|---|
| POST | `/api/trials/seed` | زرع بيانات تجريبية |
| POST | `/api/trials/seed/reset` | حذف المتجر التجريبي بالكامل |

- متاح لأدوار: `trial_store_admin` · `store_admin` · `developer`.
- معاملة واحدة + idempotent.
- `/api/trials` مثبّت مسبقًا في `server.js`.

---

## 5) المحتوى المزروع
| الكيان | العدد |
|---|---|
| وحدات | 2 (قطعة أساس + كرتون ×12) |
| تصنيف/شركة | 1 + 1 |
| منتجات | 4 (منها صنف تحت الحد الأدنى) |
| عملاء | 3 |
| موردون | 2 |
| فاتورة بيع | 2 (مدفوعة + آجلة) |
| فاتورة شراء | 1 |
| مصروف | 1 (إيجار مدفوع) |
| صندوق خزينة | 1 برصيد 1000 |
| سندات خزينة | 3 |
| وردية مفتوحة | 1 |
| ولاء + إشعار | 2 + 1 |

---

## 6) ما لا يفعله الزرع
| البند | السبب |
|---|---|
| لا يعدّل مستخدمين قدامى | يستخدم `userId` الممرّر |
| لا يرسل إيميلات | إدراج SQL مباشر |
| لا ينتج `audit_log` | لا يمرّ عبر HTTP |
| لا يمسّ `role_permissions` | يضع `{}` فقط |

---

## 7) شروط الأمان
| # | الشرط |
|---|---|
| 1 | اتصال owner (يتجاوز RLS) |
| 2 | التحقق أن `tenant.is_demo` قبل الحذف |
| 3 | معاملة واحدة تشمل كل الإدخالات |
| 4 | `ON CONFLICT` في الجداول ذات القيود الفريدة |
| 5 | عدم استخدامه على tenant حقيقي |

---

## 8) الواجهة (مقترح)
- شارة 🧪 في القوائم: `tenant.is_demo`.
- زر «إعادة تعيين البيانات التجريبية» → `POST /trial/seed/reset`.
- استثناء المتاجر التجريبية من تحليلات المنصة.
