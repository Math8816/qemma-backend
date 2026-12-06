-- ═══════════════════════════════════════════════════════════════
--  009_loyalty_schema_ensure.sql
--  يضمن وجود كل الأعمدة/الفهارس التي يحتاجها routes/loyalty.js
--  ✅ آمن للتشغيل المتكرر (Idempotent)
--  ⚠️ شغّله قبل نشر routes/loyalty.js
-- ═══════════════════════════════════════════════════════════════

BEGIN;

-- ───────────────────────────────────────────────
-- 1) loyalty_points — الأعمدة
-- ───────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_points' AND column_name = 'points'
  ) THEN
    ALTER TABLE public.loyalty_points ADD COLUMN points integer NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_points' AND column_name = 'total_points_earned'
  ) THEN
    ALTER TABLE public.loyalty_points ADD COLUMN total_points_earned integer NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_points' AND column_name = 'tier'
  ) THEN
    ALTER TABLE public.loyalty_points ADD COLUMN tier text NOT NULL DEFAULT 'bronze';
  END IF;

  -- ⚠️ هذا العمود كان مفقودًا — سببه المرجّح لخطأ 500
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_points' AND column_name = 'last_updated'
  ) THEN
    ALTER TABLE public.loyalty_points ADD COLUMN last_updated timestamptz NOT NULL DEFAULT NOW();
  END IF;

  -- يساعد /api/generic/loyalty_points (الترتيب الافتراضي created_at)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_points' AND column_name = 'created_at'
  ) THEN
    ALTER TABLE public.loyalty_points ADD COLUMN created_at timestamptz NOT NULL DEFAULT NOW();
  END IF;
END $$;

-- ───────────────────────────────────────────────
-- 2) loyalty_points — قيود/فهارس
-- ───────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS loyalty_points_tenant_customer_key
  ON public.loyalty_points (tenant_id, customer_id);

ALTER TABLE public.loyalty_points DROP CONSTRAINT IF EXISTS loyalty_points_points_non_negative;
ALTER TABLE public.loyalty_points
  ADD CONSTRAINT loyalty_points_points_non_negative CHECK (points >= 0);

ALTER TABLE public.loyalty_points DROP CONSTRAINT IF EXISTS loyalty_points_earned_non_negative;
ALTER TABLE public.loyalty_points
  ADD CONSTRAINT loyalty_points_earned_non_negative CHECK (total_points_earned >= 0);

ALTER TABLE public.loyalty_points DROP CONSTRAINT IF EXISTS loyalty_points_tier_check;
ALTER TABLE public.loyalty_points
  ADD CONSTRAINT loyalty_points_tier_check
  CHECK (tier IN ('bronze', 'silver', 'gold', 'platinum'));

-- ───────────────────────────────────────────────
-- 3) loyalty_transactions — الأعمدة
-- ───────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'points'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN points integer NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'type'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN type text NOT NULL DEFAULT 'earn';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'invoice_id'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN invoice_id uuid;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'invoice_number'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN invoice_number text;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'source'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN source text DEFAULT 'purchase';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'description'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN description text;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loyalty_transactions' AND column_name = 'created_at'
  ) THEN
    ALTER TABLE public.loyalty_transactions ADD COLUMN created_at timestamptz NOT NULL DEFAULT NOW();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS loyalty_tx_tenant_customer_idx
  ON public.loyalty_transactions (tenant_id, customer_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_tx_invoice_earn_key
  ON public.loyalty_transactions (tenant_id, invoice_id)
  WHERE type = 'earn' AND invoice_id IS NOT NULL;

-- ───────────────────────────────────────────────
-- 4) تهيئة المستويات الحالية
-- ───────────────────────────────────────────────
UPDATE public.loyalty_points
   SET tier = CASE
                 WHEN total_points_earned >= 5000 THEN 'platinum'
                 WHEN total_points_earned >= 2000 THEN 'gold'
                 WHEN total_points_earned >= 500  THEN 'silver'
                 ELSE 'bronze'
               END
 WHERE tier IS NULL OR tier = 'bronze';

COMMIT;
