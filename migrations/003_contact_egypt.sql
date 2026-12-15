-- ═══════════════════════════════════════════════════════════════
--  003_contact_egypt.sql
--  تحديث بيانات الاتصال المحفوظة في admin_settings إلى مصر
--  (الافتراضيات تغيّرت أيضًا في registry.js و settings.js)
--  idempotent — آمن للتشغيل أكثر من مرة
-- ═══════════════════════════════════════════════════════════════

BEGIN;

UPDATE admin_settings
SET value = '01065110800', updated_at = NOW()
WHERE key = 'contactPhone';

UPDATE admin_settings
SET value = '01128623521', updated_at = NOW()
WHERE key = 'contactWhatsapp';

UPDATE admin_settings
SET value = 'القاهرة، مصر', updated_at = NOW()
WHERE key = 'contactAddress';

UPDATE admin_settings
SET value = 'Cairo, Egypt', updated_at = NOW()
WHERE key = 'contactAddressEn';

COMMIT;
