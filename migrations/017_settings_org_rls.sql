-- ═══════════════════════════════════════════════════════════════
--  017_settings_org_rls.sql
--  سياسات RLS لكتابة إعدادات السلسلة (settings.organization_id)
--  + كتابة admin_settings للمطوّر
--
--  شغّله إذا فشل حفظ:
--   - صلاحيات فريق السلسلة (owner)
--   - أو أسعار/حدود الباقات (developer) بخطأ 42501
--  Idempotent
-- ═══════════════════════════════════════════════════════════════

BEGIN;

-- ───────────────────────────────────────────────
-- 1) settings: مالك/مدير السلسلة يكتب صفوف سلسته
-- ───────────────────────────────────────────────
DROP POLICY IF EXISTS settings_org_insert ON public.settings;
CREATE POLICY settings_org_insert ON public.settings
  FOR INSERT
  WITH CHECK (
    organization_id IS NOT NULL
    AND organization_id = public.user_organization_id()
    AND (public.is_owner() OR public.is_developer())
  );

DROP POLICY IF EXISTS settings_org_update ON public.settings;
CREATE POLICY settings_org_update ON public.settings
  FOR UPDATE
  USING (
    organization_id IS NOT NULL
    AND organization_id = public.user_organization_id()
    AND (public.is_owner() OR public.is_developer())
  )
  WITH CHECK (
    organization_id IS NOT NULL
    AND organization_id = public.user_organization_id()
    AND (public.is_owner() OR public.is_developer())
  );

DROP POLICY IF EXISTS settings_org_select ON public.settings;
CREATE POLICY settings_org_select ON public.settings
  FOR SELECT
  USING (
    organization_id IS NOT NULL
    AND organization_id = public.user_organization_id()
    AND (public.is_owner() OR public.is_developer())
  );

-- ───────────────────────────────────────────────
-- 2) admin_settings: كتابة المطوّر فقط
-- ───────────────────────────────────────────────
DROP POLICY IF EXISTS admin_settings_dev_write ON public.admin_settings;
CREATE POLICY admin_settings_dev_write ON public.admin_settings
  FOR ALL
  USING (public.is_developer())
  WITH CHECK (public.is_developer());

COMMIT;
