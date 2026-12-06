-- ═══════════════════════════════════════════════════════════════
--  011_tenant_logo_function.sql
--  تحديث شعار المتجر بأمان دون توسيع سياسة UPDATE على tenants
--  - developer: أي متجر
--  - غيره: متجره فقط (user_tenant_id)
--  ✅ idempotent
-- ═══════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION public.set_tenant_logo(p_tenant_id uuid, p_logo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor_id uuid := auth.uid();
  actor_role text;
  actor_tenant uuid;
  changed integer;
BEGIN
  IF actor_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT role, tenant_id INTO actor_role, actor_tenant
    FROM public.users WHERE id = actor_id;

  IF actor_role IS NULL THEN
    RETURN false;
  END IF;

  IF actor_role <> 'developer' AND actor_tenant IS DISTINCT FROM p_tenant_id THEN
    RETURN false;
  END IF;

  UPDATE public.tenants
     SET logo = p_logo, updated_at = NOW()
   WHERE id = p_tenant_id;

  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.set_tenant_logo(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_tenant_logo(uuid, text) TO authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qemma_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.set_tenant_logo(uuid, text) TO qemma_app';
  END IF;
END $$;

COMMIT;
