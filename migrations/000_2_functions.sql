-- ═══════════════════════════════════════════════════════════
--  Baseline Schema — qemma-services
--  وُلِّد آليًا من كتالوج PostgreSQL (scripts/dump-schema.js)
--  التاريخ: 2026-12-14T23:24:32.799Z
--  يشمل: schemas, extensions, tables, constraints, indexes,
--          functions, triggers, RLS policies, grants
-- ═══════════════════════════════════════════════════════════

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;


-- ══ 000_2_functions.sql — دوال · مشغّلات · RLS · سياسات · صلاحيات ══

-- ─── Functions ───
-- auth.jwt
CREATE OR REPLACE FUNCTION auth.jwt()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb;
$function$;

-- auth.role
CREATE OR REPLACE FUNCTION auth.role()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(current_setting('request.jwt.claim.role', true), 'anon');
$function$;

-- auth.uid
CREATE OR REPLACE FUNCTION auth.uid()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$function$;

-- public.current_actor_id
CREATE OR REPLACE FUNCTION public.current_actor_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$function$;

-- public.enforce_tenant_name_lock
CREATE OR REPLACE FUNCTION public.enforce_tenant_name_lock()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
$function$;

-- public.get_year_month
CREATE OR REPLACE FUNCTION public.get_year_month(date_val date)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
AS $function$
  SELECT to_char(date_val, 'YYYY-MM');
$function$;

-- public.guard_users_write
CREATE OR REPLACE FUNCTION public.guard_users_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

-- public.is_developer
CREATE OR REPLACE FUNCTION public.is_developer()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'developer'
  );
$function$;

-- public.is_owner
CREATE OR REPLACE FUNCTION public.is_owner()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid()
      AND role IN ('owner', 'org_admin', 'org_accountant')
  );
$function$;

-- public.role_rank
CREATE OR REPLACE FUNCTION public.role_rank(p_role text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
AS $function$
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
$function$;

-- public.set_tenant_logo
CREATE OR REPLACE FUNCTION public.set_tenant_logo(p_tenant_id uuid, p_logo text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

-- public.treasury_touch_updated_at
CREATE OR REPLACE FUNCTION public.treasury_touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

-- public.user_organization_id
CREATE OR REPLACE FUNCTION public.user_organization_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT organization_id FROM public.users WHERE id = auth.uid();
$function$;

-- public.user_role
CREATE OR REPLACE FUNCTION public.user_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT role FROM public.users WHERE id = auth.uid();
$function$;

-- public.user_tenant_id
CREATE OR REPLACE FUNCTION public.user_tenant_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT COALESCE(
    (SELECT tenant_id FROM public.users WHERE id = auth.uid()),
    (SELECT tenant_id FROM public.trial_signups
      WHERE id = auth.uid()
        AND is_active = true
      ORDER BY created_at DESC
      LIMIT 1)
  );
$function$;


-- ─── Triggers ───
CREATE TRIGGER trg_tenant_name_lock BEFORE UPDATE OF name ON tenants FOR EACH ROW EXECUTE FUNCTION enforce_tenant_name_lock();
CREATE TRIGGER trg_treasury_accounts_touch BEFORE UPDATE ON treasury_accounts FOR EACH ROW EXECUTE FUNCTION treasury_touch_updated_at();
CREATE TRIGGER users_guard_write BEFORE INSERT OR DELETE OR UPDATE ON users FOR EACH ROW EXECUTE FUNCTION guard_users_write();


-- ─── Row Level Security ───
ALTER TABLE "public"."accounting_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."admin_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."audit_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cash_counts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cash_shifts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."companies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."employee_achievements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."employee_activity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."inventory_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ledger_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."loyalty_points" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."loyalty_tiers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."loyalty_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."operating_expense_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."operating_expenses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."period_closing_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."product_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."purchase_invoice_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."purchase_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."return_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."returns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sales_invoice_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sales_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sales_reps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."stock" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."treasury_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."treasury_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."treasury_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_signups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;


-- ─── Policies ───
CREATE POLICY "accounting_periods_all" ON "public"."accounting_periods" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "admin_settings_all" ON "public"."admin_settings" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_developer());
CREATE POLICY "admin_settings_dev_write" ON "public"."admin_settings" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_developer()) WITH CHECK (is_developer());
CREATE POLICY "audit_log_insert" ON "public"."audit_log" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((is_developer() OR (tenant_id IS NULL) OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id())) OR ((user_id IS NOT NULL) AND (user_id = uid()))));
CREATE POLICY "audit_log_select" ON "public"."audit_log" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((is_developer() OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id())) OR ((user_id IS NOT NULL) AND (user_id = uid()))));
CREATE POLICY "branches_modify" ON "public"."branches" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (is_owner() AND (organization_id = user_organization_id()))));
CREATE POLICY "branches_select" ON "public"."branches" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((is_developer() OR (is_owner() AND (organization_id = user_organization_id())) OR (tenant_id = user_tenant_id())));
CREATE POLICY "cash_counts_tenant_all" ON "public"."cash_counts" AS PERMISSIVE FOR ALL TO PUBLIC USING ((tenant_id = user_tenant_id())) WITH CHECK ((tenant_id = user_tenant_id()));
CREATE POLICY "cash_shifts_tenant_all" ON "public"."cash_shifts" AS PERMISSIVE FOR ALL TO PUBLIC USING ((tenant_id = user_tenant_id())) WITH CHECK ((tenant_id = user_tenant_id()));
CREATE POLICY "categories_all" ON "public"."categories" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "companies_all" ON "public"."companies" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "customers_all" ON "public"."customers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "employee_achievements_all" ON "public"."employee_achievements" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "employee_activity_all" ON "public"."employee_activity" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "inventory_log_all" ON "public"."inventory_log" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "ledger_entries_all" ON "public"."ledger_entries" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "loyalty_points_all" ON "public"."loyalty_points" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "loyalty_tiers_all" ON "public"."loyalty_tiers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "loyalty_transactions_all" ON "public"."loyalty_transactions" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "notifications_all" ON "public"."notifications" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (user_id = uid()) OR (tenant_id = user_tenant_id())));
CREATE POLICY "operating_expense_entries_all" ON "public"."operating_expense_entries" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "operating_expenses_all" ON "public"."operating_expenses" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "organizations_delete" ON "public"."organizations" AS PERMISSIVE FOR DELETE TO PUBLIC USING (is_developer());
CREATE POLICY "organizations_insert" ON "public"."organizations" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (is_developer());
CREATE POLICY "organizations_select" ON "public"."organizations" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((is_developer() OR (owner_id = uid()) OR (id = user_organization_id())));
CREATE POLICY "organizations_update" ON "public"."organizations" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((is_developer() OR (owner_id = uid())));
CREATE POLICY "period_closing_log_all" ON "public"."period_closing_log" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "product_units_all" ON "public"."product_units" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "products_all" ON "public"."products" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "purchase_invoice_items_all" ON "public"."purchase_invoice_items" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "purchase_invoices_all" ON "public"."purchase_invoices" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "return_items_all" ON "public"."return_items" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "returns_all" ON "public"."returns" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "sales_invoice_items_all" ON "public"."sales_invoice_items" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "sales_invoices_all" ON "public"."sales_invoices" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "sales_reps_all" ON "public"."sales_reps" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id())));
CREATE POLICY "settings_all" ON "public"."settings" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (is_owner() AND (tenant_id IN ( SELECT t.id
   FROM tenants t
  WHERE (t.organization_id = user_organization_id())))))) WITH CHECK ((is_developer() OR (tenant_id = user_tenant_id()) OR (is_owner() AND (tenant_id IN ( SELECT t.id
   FROM tenants t
  WHERE (t.organization_id = user_organization_id()))))));
CREATE POLICY "settings_org_insert" ON "public"."settings" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (((organization_id IS NOT NULL) AND (organization_id = user_organization_id()) AND (is_owner() OR is_developer())));
CREATE POLICY "settings_org_select" ON "public"."settings" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((organization_id IS NOT NULL) AND (organization_id = user_organization_id()) AND (is_owner() OR is_developer())));
CREATE POLICY "settings_org_update" ON "public"."settings" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (((organization_id IS NOT NULL) AND (organization_id = user_organization_id()) AND (is_owner() OR is_developer()))) WITH CHECK (((organization_id IS NOT NULL) AND (organization_id = user_organization_id()) AND (is_owner() OR is_developer())));
CREATE POLICY "stock_all" ON "public"."stock" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "suppliers_all" ON "public"."suppliers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "tenants_delete" ON "public"."tenants" AS PERMISSIVE FOR DELETE TO PUBLIC USING (is_developer());
CREATE POLICY "tenants_insert" ON "public"."tenants" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (is_developer());
CREATE POLICY "tenants_select" ON "public"."tenants" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((is_developer() OR (is_owner() AND (organization_id = user_organization_id())) OR (id = user_tenant_id())));
CREATE POLICY "tenants_update" ON "public"."tenants" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((is_developer() OR (is_owner() AND (organization_id = user_organization_id()))));
CREATE POLICY "tenants_update_own" ON "public"."tenants" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((id = ( SELECT u.tenant_id
   FROM users u
  WHERE (u.id = uid())))) WITH CHECK ((id = ( SELECT u.tenant_id
   FROM users u
  WHERE (u.id = uid()))));
CREATE POLICY "transactions_all" ON "public"."transactions" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "treasury_accounts_tenant_all" ON "public"."treasury_accounts" AS PERMISSIVE FOR ALL TO PUBLIC USING ((tenant_id = user_tenant_id())) WITH CHECK ((tenant_id = user_tenant_id()));
CREATE POLICY "treasury_transactions_tenant_all" ON "public"."treasury_transactions" AS PERMISSIVE FOR ALL TO PUBLIC USING ((tenant_id = user_tenant_id())) WITH CHECK ((tenant_id = user_tenant_id()));
CREATE POLICY "treasury_transfers_tenant_all" ON "public"."treasury_transfers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((tenant_id = user_tenant_id())) WITH CHECK ((tenant_id = user_tenant_id()));
CREATE POLICY "trial_signups_delete" ON "public"."trial_signups" AS PERMISSIVE FOR DELETE TO PUBLIC USING (is_developer());
CREATE POLICY "trial_signups_insert" ON "public"."trial_signups" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY "trial_signups_select" ON "public"."trial_signups" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((is_developer() OR (email = (jwt() ->> 'email'::text))));
CREATE POLICY "trial_signups_update" ON "public"."trial_signups" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (is_developer());
CREATE POLICY "units_all" ON "public"."units" AS PERMISSIVE FOR ALL TO PUBLIC USING ((is_developer() OR (tenant_id = user_tenant_id()) OR (organization_id = user_organization_id())));
CREATE POLICY "users_delete" ON "public"."users" AS PERMISSIVE FOR DELETE TO PUBLIC USING ((is_developer() OR ((organization_id IS NOT NULL) AND (organization_id = user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id()))));
CREATE POLICY "users_insert" ON "public"."users" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((is_developer() OR ((organization_id IS NOT NULL) AND (organization_id = user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id()))));
CREATE POLICY "users_select" ON "public"."users" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((is_developer() OR (id = uid()) OR ((organization_id IS NOT NULL) AND (organization_id = user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id()))));
CREATE POLICY "users_update" ON "public"."users" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((is_developer() OR (id = uid()) OR ((organization_id IS NOT NULL) AND (organization_id = user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id())))) WITH CHECK ((is_developer() OR (id = uid()) OR ((organization_id IS NOT NULL) AND (organization_id = user_organization_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = user_tenant_id()))));


-- ─── Grants ───
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";
GRANT USAGE ON SCHEMA "public" TO "qemma_app";
GRANT USAGE ON SCHEMA "auth" TO "anon";
GRANT USAGE ON SCHEMA "auth" TO "authenticated";
GRANT USAGE ON SCHEMA "auth" TO "service_role";
GRANT USAGE ON SCHEMA "auth" TO "qemma_app";
GRANT USAGE ON SCHEMA "storage" TO "anon";
GRANT USAGE ON SCHEMA "storage" TO "authenticated";
GRANT USAGE ON SCHEMA "storage" TO "service_role";
GRANT USAGE ON SCHEMA "storage" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."accounting_periods" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."admin_settings" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."audit_log" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."backups" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."branches" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_counts" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_counts" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_counts" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_counts" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_shifts" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_shifts" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_shifts" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."cash_shifts" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."categories" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."companies" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."customers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."email_verifications" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_achievements" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."employee_activity" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."idempotency_keys" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."inventory_log" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."ledger_entries" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_points" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_tiers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."loyalty_transactions" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."notifications" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expense_entries" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."operating_expenses" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."organizations" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."password_resets" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."period_closing_log" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."product_units" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."products" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoice_items" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."purchase_invoices" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."refresh_tokens" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."return_items" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."returns" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoice_items" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_invoices" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."sales_reps" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."settings" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."stock" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."suppliers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."tenants" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."transactions" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_accounts" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_accounts" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_accounts" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_accounts" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transactions" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transactions" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transactions" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transactions" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transfers" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transfers" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transfers" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."treasury_transfers" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."trial_signups" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."two_factor_auth" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."units" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "public"."users" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."buckets" TO "service_role";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "anon";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "authenticated";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "qemma_app";
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE "storage"."objects" TO "service_role";


-- ─── Done ───

