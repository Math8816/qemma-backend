-- ═══════════════════════════════════════════════════════════
--  010_replace_usd_with_aed.sql
--  Remove USD and replace it with AED (UAE Dirham).
--  Existing stored USD plan prices are converted at the official peg
--  (1 USD = 3.6725 AED) and rounded to 2 decimals.
--  Idempotent enough to re-run safely on rows already migrated.
-- ═══════════════════════════════════════════════════════════

BEGIN;

DO $migration$
DECLARE
  rec record;
  settings_json jsonb;
  usd_plans jsonb;
  aed_plans jsonb;
  plan record;
  plan_obj jsonb;
BEGIN
  FOR rec IN
    SELECT id, value
      FROM admin_settings
     WHERE key = 'planPrices'
  LOOP
    BEGIN
      settings_json := rec.value::jsonb;
    EXCEPTION WHEN others THEN
      CONTINUE;
    END;

    IF settings_json IS NULL OR NOT (settings_json ? 'USD') THEN
      CONTINUE;
    END IF;

    usd_plans := settings_json -> 'USD';
    aed_plans := '{}'::jsonb;

    FOR plan IN SELECT key, value FROM jsonb_each(usd_plans)
    LOOP
      plan_obj := jsonb_build_object(
        'monthly', round(COALESCE((plan.value ->> 'monthly')::numeric, 0) * 3.6725, 2),
        'annual', round(COALESCE((plan.value ->> 'annual')::numeric, 0) * 3.6725, 2)
      );
      aed_plans := jsonb_set(aed_plans, ARRAY[plan.key], plan_obj, true);
    END LOOP;

    settings_json := jsonb_set(settings_json - 'USD', '{AED}', aed_plans, true);

    UPDATE admin_settings
       SET value = settings_json::text,
           updated_at = NOW()
     WHERE id = rec.id;
  END LOOP;
END
$migration$;

-- Platform currency (if it was stored as USD).
UPDATE admin_settings
   SET value = 'AED', updated_at = NOW()
 WHERE key = 'currency'
   AND UPPER(BTRIM(value)) = 'USD';

-- Tenant / organization currency settings.
UPDATE settings
   SET value = 'AED', updated_at = NOW()
 WHERE key = 'currency'
   AND UPPER(BTRIM(value)) = 'USD';

-- Make sure the symbols for those migrated scopes become AED too.
UPDATE settings
   SET value = 'د.إ', updated_at = NOW()
 WHERE key = 'currency_symbol'
   AND (
     tenant_id IN (
       SELECT tenant_id FROM settings
        WHERE key = 'currency' AND value = 'AED'
     )
     OR organization_id IN (
       SELECT organization_id FROM settings
        WHERE key = 'currency' AND value = 'AED'
     )
   );

COMMIT;
