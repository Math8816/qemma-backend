-- ═══════════════════════════════════════════════════════════════
--  023_trial_tenant_identity.sql
--  إصلاح: مستخدمو التجربة (trial_signups) لا يوجد لهم صف في users
--  ⇒ user_tenant_id() كانت ترجع NULL ⇒ RLS تخفي المحل (404).
--
--  الحل: fallback إلى trial_signups بنفس auth.uid().
--  ✅ Idempotent — لا يغيّر أي بيانات.
-- ═══════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION public.user_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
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

COMMIT;
