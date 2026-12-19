// Shared advisory lock for platform-level maintenance operations:
// manual/automatic backups, restore, and full wipe.
const servicePool = require('../../db-service');

const MAINTENANCE_LOCK_ID = 782341;

async function withAdvisoryLock(lockId, fn) {
  const client = await servicePool.connect();
  let acquired = false;
  try {
    const res = await client.query(
      'SELECT pg_try_advisory_lock($1) AS acquired',
      [lockId]
    );
    acquired = Boolean(res.rows[0]?.acquired);
    if (!acquired) {
      const err = new Error('maintenance_in_progress');
      err.code = 'maintenance_in_progress';
      throw err;
    }
    return await fn();
  } finally {
    if (acquired) {
      await client.query('SELECT pg_advisory_unlock($1)', [lockId]).catch(() => {});
    }
    client.release();
  }
}

async function withMaintenanceLock(fn) {
  return withAdvisoryLock(MAINTENANCE_LOCK_ID, fn);
}

module.exports = {
  MAINTENANCE_LOCK_ID,
  withAdvisoryLock,
  withMaintenanceLock,
};
