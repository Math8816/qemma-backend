-- ═══════════════════════════════════════════════════════════════
--  015_settings_governance.sql
--  حوكمة الإعدادات والهوية (إنتاج) — Idempotent
--
--  1) سياسة RLS تسمح لمدير المحل بتحديث صف محله (اتصال/شعار)
--  2) Trigger يمنع تغيير tenants.name إلا للمطوّر أو مالك السلسلة
--  3) فهارس أداء مكمّلة
-- ═══════════════════════════════════════════════════════════════

BEGIN;

-- ───────────────────────────────────────────────
-- 1) السماح لمدير المحل بتحديث صف محله (RLS)
--    (الاسم محمي بالـ trigger أدناه، لا بالسياسة)
-- ───────────────────────────────────────────────
DROP POLICY IF EXISTS tenants_update_own ON public.tenants;

CREATE POLICY tenants_update_own ON public.tenants
  FOR UPDATE
  USING (id = public.user_tenant_id())
  WITH CHECK (id = public.user_tenant_id());

-- ───────────────────────────────────────────────
-- 2) قفل الاسم: developer أو owner السلسلة فقط
-- ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_tenant_name_lock()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    IF NOT (
      public.is_developer()
      OR (
        public.is_owner()
        AND OLD.organization_id IS NOT NULL
        AND OLD.organization_id = public.user_organization_id()
      )
    ) THEN
      RAISE EXCEPTION 'tenant_name_locked'
        USING ERRCODE = '42501',
              HINT = 'اسم المحل يُعدَّل من لوحة المطوّر أو عبر مسار الفرع للمالك';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenant_name_lock ON public.tenants;

CREATE TRIGGER trg_tenant_name_lock
  BEFORE UPDATE OF name ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_tenant_name_lock();

-- ───────────────────────────────────────────────
-- 3) فهارس أداء مكمّلة
-- ───────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_branches_org_active
  ON public.branches (organization_id, is_active);

CREATE INDEX IF NOT EXISTS idx_settings_tenant_updated
  ON public.settings (tenant_id, updated_at DESC);

COMMIT;
