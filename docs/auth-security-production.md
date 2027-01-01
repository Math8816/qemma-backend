# Auth & Session Security — Production Runbook

## What is implemented in code

- `user_sessions` registry with absolute expiry, idle expiry, revocation, and IP/user-agent metadata.
- `refresh_tokens.session_id` linking and rotation inside the same session.
- Refresh-token reuse detection: reusing a rotated token revokes the whole session.
- Access-token TTL default: **900 seconds (15 minutes)**.
- Session policy by role:

| Role | Idle logout | Absolute session |
|---|---:|---:|
| developer | 15 min | 4 hours |
| owner / org_admin | 30 min | 8 hours |
| store_admin / store_manager | 60 min | 8 hours |
| employee / trial_store_admin | 60 min | 12 hours |
| default | 60 min | 12 hours |

- `optionalAuth` / `requireAuth` validate the session, user active state, idle/absolute expiry, and refresh role/tenant data from the database. Sessions are cached for max 5 seconds.
- Temporary JWTs (password reset, 2FA pending) are rejected as API access tokens.
- Logout revokes the **current session** (current device); legacy sessionless tokens still revoke all user sessions.
- Password reset revokes all sessions and refresh tokens.
- Disabled users are rejected on the next session-validation cache expiry (≤5 seconds).
- Persistent failed-login tracking (`login_attempts`) by normalized email.
- Login lockout after `LOGIN_MAX_ATTEMPTS` failures for `LOGIN_LOCK_MINUTES`.
- Progressive login failure delay.
- Separate route limiters:
  - `loginIpLimiter` — broad per-IP login ceiling.
  - `loginLimiter` — per-IP+email login ceiling.
  - `refreshLimiter` — separate refresh ceiling.
- Frontend:
  - Stores `session_id`, `absolute_expires_at`, `idle_timeout_minutes`.
  - Idle warning 2 minutes before idle expiry with a continue action.
  - Forced logout on idle/absolute expiry.
  - Cross-tab login/logout broadcast and storage-event fallback.
  - Shared activity timestamp across tabs.
  - Cross-tab Web Locks around token refresh and offline stock writes.
  - Background refresh does not count as user activity; active offline sessions send last local activity on refresh.

## Required deployment steps

1. Apply the migration on Neon:

```sql
-- file: migrations/029_session_security.sql
```

2. Ensure environment variables:

```text
ACCESS_TOKEN_TTL_SECONDS=900
LOGIN_MAX_ATTEMPTS=10
LOGIN_LOCK_MINUTES=15
LOGIN_WINDOW_MINUTES=15
LOGIN_FAILURE_DELAY_MS=250
SESSION_IDLE_WARNING_MINUTES=2
```

3. Deploy backend and frontend together.
4. Users with old untracked sessions may need one refresh/re-login to obtain a tracked session.
5. Confirm the developer/admin accounts have 2FA enabled before enforcing 2FA in production.

## Code-level test evidence

- 66/66 backend unit tests pass.
- Session API checks pass: TTL 900s, session binding, refresh rotation, reuse detection, idle/absolute expiry, active offline refresh, password-reset revocation, logout isolation, lockout.
- Trial and 2FA login checks pass.
- Temporary token rejection checks pass.
- Frontend build passes.
- Frontend sync/catalog/invoice-stock checks pass.

## External/platform items still required (not code)

1. **Edge WAF / DDoS protection**: Cloudflare or Vercel Firewall in front of the frontend and `/auth/*`.
2. **CAPTCHA**: Cloudflare Turnstile/hCaptcha after repeated failed attempts. Current backend has progressive delay and lockout, but no CAPTCHA widget/provider.
3. **Shared rate-limit store**: Express limiters currently use MemoryStore. If more than one backend instance runs, use Redis or a shared PostgreSQL store so counters are shared and survive restarts. The account lockout table is already persistent in PostgreSQL.
4. **Token storage hardening**: tokens are still in localStorage. The recommended end-state is an httpOnly Secure SameSite refresh cookie with access token in memory (ideally via a same-site BFF/reverse proxy). This needs an architectural/domain decision because the frontend and API are currently on different origins.
5. **2FA enforcement**: 2FA is supported and used when enabled, but not yet mandatory for developer/owner roles. Enable 2FA on those accounts first, then add a policy flag and setup flow before enforcing.
6. **Monitoring/alerts**: define alerts for 401/429 spikes, login lockouts, refresh reuse detections, and backup/session-cleanup failures. Sentry and structured logs already exist.
7. **Load test**: verify the login limiter and session DB queries under expected store/cashier concurrency.
