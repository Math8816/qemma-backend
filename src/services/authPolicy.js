// Central authentication/session policy shared by auth routes and middleware.

const envNumber = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const ACCESS_TOKEN_TTL_SECONDS = envNumber('ACCESS_TOKEN_TTL_SECONDS', 15 * 60);

const LOGIN_MAX_ATTEMPTS = envNumber('LOGIN_MAX_ATTEMPTS', 10);
const LOGIN_LOCK_MINUTES = envNumber('LOGIN_LOCK_MINUTES', 15);
const LOGIN_WINDOW_MINUTES = envNumber('LOGIN_WINDOW_MINUTES', 15);
const LOGIN_FAILURE_DELAY_MS = envNumber('LOGIN_FAILURE_DELAY_MS', 250);
const IDLE_WARNING_MINUTES = envNumber('SESSION_IDLE_WARNING_MINUTES', 2);

// Absolute caps are fixed at login. Idle limits are re-evaluated on every
// request/refresh using the user's current role.
const ROLE_POLICIES = Object.freeze({
  developer: { idleMinutes: 15, absoluteHours: 4 },
  owner: { idleMinutes: 30, absoluteHours: 8 },
  org_admin: { idleMinutes: 30, absoluteHours: 8 },
  store_admin: { idleMinutes: 60, absoluteHours: 8 },
  store_manager: { idleMinutes: 60, absoluteHours: 8 },
  employee: { idleMinutes: 60, absoluteHours: 12 },
  trial_store_admin: { idleMinutes: 60, absoluteHours: 12 },
  default: { idleMinutes: 60, absoluteHours: 12 },
});

function getSessionPolicy(role) {
  return ROLE_POLICIES[role] || ROLE_POLICIES.default;
}

function absoluteExpiryDate(role, startedAt = Date.now()) {
  const { absoluteHours } = getSessionPolicy(role);
  return new Date(startedAt + absoluteHours * 60 * 60 * 1000);
}

function isSessionAbsoluteExpired(session, now = Date.now()) {
  if (!session?.absolute_expires_at) return true;
  return new Date(session.absolute_expires_at).getTime() <= now;
}

function isSessionIdleExpired(session, role, now = Date.now()) {
  if (!session?.last_seen_at) return true;
  const { idleMinutes } = getSessionPolicy(role);
  return now - new Date(session.last_seen_at).getTime() > idleMinutes * 60 * 1000;
}

module.exports = {
  ACCESS_TOKEN_TTL_SECONDS,
  LOGIN_MAX_ATTEMPTS,
  LOGIN_LOCK_MINUTES,
  LOGIN_WINDOW_MINUTES,
  LOGIN_FAILURE_DELAY_MS,
  IDLE_WARNING_MINUTES,
  ROLE_POLICIES,
  getSessionPolicy,
  absoluteExpiryDate,
  isSessionAbsoluteExpired,
  isSessionIdleExpired,
};
