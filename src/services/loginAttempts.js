const pool = require('../db-service');
const {
  LOGIN_MAX_ATTEMPTS,
  LOGIN_LOCK_MINUTES,
  LOGIN_WINDOW_MINUTES,
} = require('./authPolicy');

async function isLoginLocked(email) {
  const { rows } = await pool.query(
    `SELECT locked_until FROM login_attempts WHERE email = $1`,
    [email]
  );
  const lockedUntil = rows[0]?.locked_until;
  if (!lockedUntil) return { locked: false };

  const until = new Date(lockedUntil).getTime();
  const now = Date.now();
  if (until <= now) {
    await pool.query(
      `UPDATE login_attempts
          SET locked_until = NULL, failed_count = 0, updated_at = NOW()
        WHERE email = $1`,
      [email]
    );
    return { locked: false };
  }

  return {
    locked: true,
    lockedUntil,
    retryAfterSeconds: Math.ceil((until - now) / 1000),
  };
}

async function recordLoginFailure(email) {
  const { rows } = await pool.query(
    `INSERT INTO login_attempts
       (email, failed_count, first_failed_at, last_failed_at, updated_at)
     VALUES ($1, 1, NOW(), NOW(), NOW())
     ON CONFLICT (email) DO UPDATE SET
       failed_count = CASE
         WHEN login_attempts.last_failed_at IS NULL
           OR login_attempts.last_failed_at < NOW() - ($2 * INTERVAL '1 minute')
           THEN 1
         ELSE login_attempts.failed_count + 1
       END,
       first_failed_at = CASE
         WHEN login_attempts.last_failed_at IS NULL
           OR login_attempts.last_failed_at < NOW() - ($2 * INTERVAL '1 minute')
           THEN NOW()
         ELSE login_attempts.first_failed_at
       END,
       last_failed_at = NOW(),
       locked_until = CASE
         WHEN (
           CASE
             WHEN login_attempts.last_failed_at IS NULL
               OR login_attempts.last_failed_at < NOW() - ($2 * INTERVAL '1 minute')
               THEN 1
             ELSE login_attempts.failed_count + 1
           END
         ) >= $3
           THEN NOW() + ($4 * INTERVAL '1 minute')
         ELSE login_attempts.locked_until
       END,
       updated_at = NOW()
     RETURNING failed_count, locked_until`,
    [email, LOGIN_WINDOW_MINUTES, LOGIN_MAX_ATTEMPTS, LOGIN_LOCK_MINUTES]
  );

  const lockedUntil = rows[0]?.locked_until;
  const locked = Boolean(lockedUntil && new Date(lockedUntil).getTime() > Date.now());
  return {
    attempts: rows[0]?.failed_count || 1,
    locked,
    lockedUntil,
    retryAfterSeconds: locked
      ? Math.ceil((new Date(lockedUntil).getTime() - Date.now()) / 1000)
      : 0,
  };
}

async function clearLoginFailures(email) {
  await pool.query(`DELETE FROM login_attempts WHERE email = $1`, [email]);
}

async function cleanupLoginAttempts() {
  await pool.query(
    `DELETE FROM login_attempts
      WHERE last_failed_at < NOW() - INTERVAL '30 days'`
  );
}

module.exports = {
  isLoginLocked,
  recordLoginFailure,
  clearLoginFailures,
  cleanupLoginAttempts,
};
