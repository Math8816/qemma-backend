-- ═══════════════════════════════════════════════════════════
--  005_audit_log_rls.sql
--  تفعيل RLS على audit_log لمنع رؤية سجلات مستأجرين آخرين
--  (كانت مفتوحة: أي مستخدم مصادَق يرى كل السجلات)
--  ✅ idempotent
-- ═══════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS audit_log_select ON public.audit_log;
CREATE POLICY audit_log_select ON public.audit_log
FOR SELECT
USING (
  public.is_developer()
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
  OR (user_id IS NOT NULL AND user_id = auth.uid())
);

DROP POLICY IF EXISTS audit_log_insert ON public.audit_log;
CREATE POLICY audit_log_insert ON public.audit_log
FOR INSERT
WITH CHECK (
  public.is_developer()
  OR tenant_id IS NULL
  OR (tenant_id IS NOT NULL AND tenant_id = public.user_tenant_id())
  OR (user_id IS NOT NULL AND user_id = auth.uid())
);

COMMIT;
