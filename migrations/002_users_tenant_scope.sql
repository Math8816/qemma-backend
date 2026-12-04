-- ═══════════════════════════════════════════════════════════
--  002_users_tenant_scope.sql
--  توسيع سياسات users لتشمل نطاق الفرع (tenant) لا المؤسسة فقط
--  السبب: store_admin بلا organization_id كان لا يستطيع إدارة فريقه
--  ⚠️ الحارس users_guard_write يبقى المسؤول عن منع تصعيد الصلاحيات
--  ✅ idempotent
-- ═══════════════════════════════════════════════════════════

BEGIN;

DROP POLICY IF EXISTS users_select ON public.users;
CREATE POLICY users_select ON public.users
FOR SELECT
USING (
  public.is_developer()
  OR id = auth.uid()
  OR (organization_id IS NOT NULL AND organization_id = public.user_organization_id())
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
);

DROP POLICY IF EXISTS users_insert ON public.users;
CREATE POLICY users_insert ON public.users
FOR INSERT
WITH CHECK (
  public.is_developer()
  OR (organization_id IS NOT NULL AND organization_id = public.user_organization_id())
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
);

DROP POLICY IF EXISTS users_update ON public.users;
CREATE POLICY users_update ON public.users
FOR UPDATE
USING (
  public.is_developer()
  OR id = auth.uid()
  OR (organization_id IS NOT NULL AND organization_id = public.user_organization_id())
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
)
WITH CHECK (
  public.is_developer()
  OR id = auth.uid()
  OR (organization_id IS NOT NULL AND organization_id = public.user_organization_id())
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
);

DROP POLICY IF EXISTS users_delete ON public.users;
CREATE POLICY users_delete ON public.users
FOR DELETE
USING (
  public.is_developer()
  OR (organization_id IS NOT NULL AND organization_id = public.user_organization_id())
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
);

COMMIT;
