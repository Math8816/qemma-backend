-- ═══════════════════════════════════════════════════════════
--  029_session_security.sql
--  Server-side session registry, refresh-token session binding,
--  and persistent login-attempt lockout.
--  Idempotent.
-- ═══════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT NOW(),
  last_seen_at timestamptz NOT NULL DEFAULT NOW(),
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason text,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'user_sessions_user_id_fkey'
       AND conrelid = 'public.user_sessions'::regclass
  ) THEN
    ALTER TABLE public.user_sessions
      ADD CONSTRAINT user_sessions_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_user_sessions_user
  ON public.user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_absolute
  ON public.user_sessions (absolute_expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_revoked
  ON public.user_sessions (revoked_at);

ALTER TABLE public.refresh_tokens
  ADD COLUMN IF NOT EXISTS session_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'refresh_tokens_session_id_fkey'
       AND conrelid = 'public.refresh_tokens'::regclass
  ) THEN
    ALTER TABLE public.refresh_tokens
      ADD CONSTRAINT refresh_tokens_session_id_fkey
      FOREIGN KEY (session_id) REFERENCES public.user_sessions(id) ON DELETE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_session
  ON public.refresh_tokens (session_id);

CREATE TABLE IF NOT EXISTS public.login_attempts (
  email text PRIMARY KEY,
  failed_count integer NOT NULL DEFAULT 0,
  first_failed_at timestamptz,
  last_failed_at timestamptz,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_locked
  ON public.login_attempts (locked_until);

COMMIT;
