-- ═══════════════════════════════════════════════════════════════
--  016_name_lock_robust.sql
--  نسخة أكثر متانة من حوكمة الاسم (لا تعتمد على دوال مساعدة قد
--  تختلف دلالتها) — Idempotent
--
--  السبب: db.js يضبط request.jwt.claim.sub فقط (لا role/tenant_id)،
--  لذلك نعتمد على جدول users عبر auth.uid() بدل public.is_owner().
-- ═══════════════════════════════════════════════════════════════

BEGIN;

-- ───────────────────────────────────────────────
-- 1) سياسة: مدير المحل يحدّث صف محله
-- ───────────────────────────────────────────────
DROP POLICY IF EXISTS tenants_update_own ON public.tenants;

CREATE POLICY tenants_update_own ON public.tenants
  FOR UPDATE
  USING (
    id = (SELECT u.tenant_id FROM public.users u WHERE u.id = auth.uid())
  )
  WITH CHECK (
    id = (SELECT u.tenant_id FROM public.users u WHERE u.id = auth.uid())
  );

-- ───────────────────────────────────────────────
-- 2) قفل الاسم — فحص مباشر من users (متانة أعلى)
-- ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_tenant_name_lock()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  actor_role text;
  actor_org  uuid;
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    SELECT u.role, u.organization_id
      INTO actor_role, actor_org
      FROM public.users u
     WHERE u.id = auth.uid();

    IF NOT (
      actor_role = 'developer'
      OR (
        actor_role IN ('owner', 'org_admin')
        AND OLD.organization_id IS NOT NULL
        AND OLD.organization_id = actor_org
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

COMMIT;
