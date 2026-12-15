-- ═══════════════════════════════════════════════════════════════
--  004_currency_egp.sql
--  1) العملة الافتراضية للمنصة: EGP
--  2) أسعار الباقات بالجنيه المصري (شهري 0/240/360/1000/2000 — سنوي 0/2400/3600/10000/20000)
--  3) اختصار العنوان إلى «مصر» / «Egypt»
--  idempotent — آمن للتشغيل أكثر من مرة
-- ═══════════════════════════════════════════════════════════════

BEGIN;

UPDATE admin_settings
SET value = 'EGP', updated_at = NOW()
WHERE key = 'currency';

UPDATE admin_settings
SET value = 'مصر', updated_at = NOW()
WHERE key = 'contactAddress';

UPDATE admin_settings
SET value = 'Egypt', updated_at = NOW()
WHERE key = 'contactAddressEn';

-- تحديث أسعار EGP داخل planPrices المحفوظة (مع الإبقاء على بقية العملات)
UPDATE admin_settings
SET value = jsonb_set(
      value::jsonb,
      '{EGP}',
      '{
        "trial": {"monthly": 0, "annual": 0},
        "standard": {"monthly": 240, "annual": 2400},
        "standard_plus": {"monthly": 360, "annual": 3600},
        "premium": {"monthly": 1000, "annual": 10000},
        "enterprise": {"monthly": 2000, "annual": 20000}
      }'::jsonb,
      true
    )::text,
    updated_at = NOW()
WHERE key = 'planPrices';

COMMIT;
