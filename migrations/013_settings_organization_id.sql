-- ═══════════════════════════════════════════════════════════════
--  013_settings_organization_id.sql
--  settings كانت بلا organization_id، و/generic يحقن organization_id
--  لكل صف جديد ⇒ 500: column "organization_id" does not exist
--  ✅ idempotent
-- ═══════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS organization_id uuid;

CREATE INDEX IF NOT EXISTS settings_organization_idx
  ON public.settings (organization_id);

-- تعبئة القيم من المحل المرتبط
UPDATE public.settings s
   SET organization_id = t.organization_id
  FROM public.tenants t
 WHERE s.tenant_id = t.id
   AND s.organization_id IS NULL;

COMMIT;
