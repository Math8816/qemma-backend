-- ═══════════════════════════════════════════════════════════════
--  002_branch_creation_rls.sql
--  إصلاح RLS: المالك/مدير السلسلة يستطيع إنشاء فرع (tenant + branch)
--
--  السبب: POST /api/organizations/:id/branches يُنشئ صفًا في tenants
--  ثم يزيد organizations.current_branches. السياسات القديمة كانت:
--    tenants_insert        : is_developer() فقط  → 42501
--    organizations_update  : is_developer() OR owner_id = uid() → يفشل org_admin
--
--  الحل (idempotent): السماح لمن ينتمي للمؤسسة (is_owner() يشمل
--  owner / org_admin / org_accountant) بإدراج tenants داخل مؤسسته
--  وتحديث مؤسسته.
--
--  ملاحظة: استُخدم auth.uid() بدل uid() ليعمل دون الاعتماد على search_path.
-- ═══════════════════════════════════════════════════════════════

BEGIN;

DROP POLICY IF EXISTS "tenants_insert" ON "public"."tenants";
CREATE POLICY "tenants_insert" ON "public"."tenants"
  AS PERMISSIVE FOR INSERT TO PUBLIC
  WITH CHECK (
    is_developer()
    OR (is_owner() AND organization_id = user_organization_id())
  );

DROP POLICY IF EXISTS "organizations_update" ON "public"."organizations";
CREATE POLICY "organizations_update" ON "public"."organizations"
  AS PERMISSIVE FOR UPDATE TO PUBLIC
  USING (
    is_developer()
    OR owner_id = auth.uid()
    OR (is_owner() AND id = user_organization_id())
  );

COMMIT;
