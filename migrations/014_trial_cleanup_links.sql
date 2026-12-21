-- ============================================================
--  014_trial_cleanup_links.sql
--  Repair legacy trial records whose tenant_id/link is missing,
--  then make tenant deletion cascade trial_signups at the DB level.
-- ============================================================

BEGIN;

-- 1) Link legacy trial signups to a tenant only when the normalized
--    email matches exactly one tenant (avoid ambiguous duplicates).
WITH candidates AS (
  SELECT
    t.id AS trial_id,
    array_agg(DISTINCT te.id) AS tenant_ids
  FROM public.trial_signups t
  JOIN public.tenants te
    ON te.email IS NOT NULL
   AND trim(te.email) <> ''
   AND lower(trim(te.email)) = lower(trim(t.email))
  WHERE t.tenant_id IS NULL
  GROUP BY t.id
)
UPDATE public.trial_signups t
SET tenant_id = c.tenant_ids[1],
    updated_at = now()
FROM candidates c
WHERE t.id = c.trial_id
  AND array_length(c.tenant_ids, 1) = 1;

-- 2) Link the mirror users row to the same trial tenant.
UPDATE public.users u
SET tenant_id = t.tenant_id,
    updated_at = now()
FROM public.trial_signups t
WHERE u.tenant_id IS NULL
  AND t.tenant_id IS NOT NULL
  AND (
    u.id = t.id
    OR lower(trim(u.email)) = lower(trim(t.email))
  )
  AND u.role = 'trial_store_admin';

-- 3) Future tenant deletions should remove their trial signup rows
--    automatically, even if an API cleanup step misses one.
ALTER TABLE public.trial_signups
  DROP CONSTRAINT IF EXISTS trial_signups_tenant_id_fkey;

ALTER TABLE public.trial_signups
  ADD CONSTRAINT trial_signups_tenant_id_fkey
  FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;

COMMIT;
