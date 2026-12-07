-- ═══════════════════════════════════════════════════════════════
--  012_settings_org_scope.sql
--  إعدادات المحل: مالك المنظمة يدير محلات منظمته
--  - مطوّر: الكل
--  - مستخدم المحل: محله فقط
--  - مالك/org_admin/org_accountant: أي محل داخل منظمته
--  - إعدادات عامة (tenant_id IS NULL): مطوّر فقط
-- ═══════════════════════════════════════════════════════════════

BEGIN;

DROP POLICY IF EXISTS settings_all ON public.settings;

CREATE POLICY settings_all ON public.settings
  FOR ALL
  USING (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR (
      is_owner()
      AND tenant_id IN (
        SELECT t.id FROM public.tenants t
         WHERE t.organization_id = user_organization_id()
      )
    )
  )
  WITH CHECK (
    is_developer()
    OR tenant_id = user_tenant_id()
    OR (
      is_owner()
      AND tenant_id IN (
        SELECT t.id FROM public.tenants t
         WHERE t.organization_id = user_organization_id()
      )
    )
  );

COMMIT;
