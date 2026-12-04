-- ═══════════════════════════════════════════════════════════
--  001_security_hardening.sql
--  ضوابط قاعدة البيانات لمنع تصعيد الصلاحيات على جدول users
--  ✅ آمن للتشغيل أكثر من مرة (idempotent)
--  ✅ يعمل على القاعدة المحلية والقاعدة المنشورة
-- ═══════════════════════════════════════════════════════════

BEGIN;

-- ─── ترتيب الأدوار (مطابق لـ src/middleware/authz.js) ───
CREATE OR REPLACE FUNCTION public.role_rank(p_role text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_role
    WHEN 'developer'         THEN 100
    WHEN 'owner'             THEN 90
    WHEN 'org_admin'         THEN 80
    WHEN 'org_accountant'    THEN 70
    WHEN 'store_admin'       THEN 60
    WHEN 'store_manager'     THEN 50
    WHEN 'accountant'        THEN 40
    WHEN 'inventory_manager' THEN 30
    WHEN 'employee'          THEN 20
    WHEN 'trial_store_admin' THEN 10
    ELSE 0
  END;
$$;

-- ─── هوية الفاعل من جلسة RLS ───
CREATE OR REPLACE FUNCTION public.current_actor_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

-- ─── الحارس ───
CREATE OR REPLACE FUNCTION public.guard_users_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor_id   uuid;
  actor      public.users%ROWTYPE;
  actor_rank integer;
  old_rank   integer;
  new_rank   integer;
BEGIN
  actor_id := public.current_actor_id();

  -- اتصال تطبيقي موثوق (pool بلا JWT) → لا تدخّل
  IF actor_id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO actor FROM public.users WHERE id = actor_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: unknown actor' USING ERRCODE = '42501';
  END IF;

  IF actor.role = 'developer' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  actor_rank := public.role_rank(actor.role);

  -- ═══ INSERT ═══
  IF TG_OP = 'INSERT' THEN
    new_rank := public.role_rank(NEW.role);
    IF new_rank >= actor_rank THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot create a user with equal or higher role'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (actor.organization_id IS NOT NULL AND NEW.organization_id = actor.organization_id)
      OR (actor.tenant_id IS NOT NULL AND NEW.tenant_id = actor.tenant_id)
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot create a user outside your scope'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- ═══ DELETE ═══
  IF TG_OP = 'DELETE' THEN
    old_rank := public.role_rank(OLD.role);
    IF OLD.id = actor.id THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot delete your own account'
        USING ERRCODE = '42501';
    END IF;
    IF old_rank >= actor_rank THEN
      RAISE EXCEPTION 'FORBIDDEN: cannot delete a user with equal or higher role'
        USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (actor.organization_id IS NOT NULL AND OLD.organization_id = actor.organization_id)
      OR (actor.tenant_id IS NOT NULL AND OLD.tenant_id = actor.tenant_id)
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN: user outside your scope' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  -- ═══ UPDATE ═══
  old_rank := public.role_rank(OLD.role);
  new_rank := public.role_rank(NEW.role);

  -- تعديل الذات: يُسمح بالبيانات العادية فقط (اسم/بريد/هاتف/كلمة مرور)
  IF OLD.id = actor.id THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'FORBIDDEN: self privilege escalation is not allowed'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'FORBIDDEN: tenant/organization change requires developer'
      USING ERRCODE = '42501';
  END IF;

  IF new_rank >= actor_rank OR old_rank >= actor_rank THEN
    RAISE EXCEPTION 'FORBIDDEN: cannot modify a user with equal or higher role'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    (actor.organization_id IS NOT NULL AND OLD.organization_id = actor.organization_id)
    OR (actor.tenant_id IS NOT NULL AND OLD.tenant_id = actor.tenant_id)
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN: user outside your scope' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_guard_write ON public.users;
CREATE TRIGGER users_guard_write
BEFORE INSERT OR UPDATE OR DELETE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.guard_users_write();

COMMIT;
