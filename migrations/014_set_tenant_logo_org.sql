-- ═══════════════════════════════════════════════════════════════
--  014_set_tenant_logo_org.sql
--  توسيع set_tenant_logo: مالك المنظمة يعدّل شعار محلات منظمته
--  ✅ idempotent (CREATE OR REPLACE)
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
  actor_org uuid;
  allowed boolean := false;
  changed integer;
BEGIN
  IF actor_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT role, tenant_id, organization_id
    INTO actor_role, actor_tenant, actor_org
    FROM public.users WHERE id = actor_id;

  IF actor_role IS NULL THEN
    RETURN false;
  END IF;

  IF actor_role = 'developer' OR actor_tenant = p_tenant_id THEN
    allowed := true;
  ELSIF actor_role IN ('owner', 'org_admin') AND actor_org IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.tenants t
       WHERE t.id = p_tenant_id AND t.organization_id = actor_org
    ) INTO allowed;
  END IF;

  IF NOT allowed THEN
    RETURN false;
  END IF;

  UPDATE public.tenants
     SET logo = p_logo, updated_at = NOW()
   WHERE id = p_tenant_id;

  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed > 0;
END;
$$;

COMMIT;
