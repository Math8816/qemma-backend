// ═══════════════════════════════════════════════════════════
//  🧹 System wipe — keep the current developer + platform settings
//  All destructive work runs inside the caller's transaction.
// ═══════════════════════════════════════════════════════════

const WIPE_PHRASES = [
  'مسح جميع البيانات',
  'WIPE ALL DATA',
];

async function getWipePreview(db, developerId) {
  const { rows } = await db.query(
    `SELECT
       (SELECT COUNT(*)::int FROM tenants) AS tenants,
       (SELECT COUNT(*)::int FROM organizations) AS organizations,
       (SELECT COUNT(*)::int FROM users WHERE id <> $1) AS users,
       (SELECT COUNT(*)::int FROM trial_signups) AS trial_signups,
       (SELECT COUNT(*)::int FROM analytics_visits) AS analytics_visits,
       (SELECT COUNT(*)::int FROM sales_invoices) AS invoices,
       (SELECT COUNT(*)::int FROM products) AS products`,
    [developerId]
  );

  return rows[0] || {};
}

async function wipeAllData(client, { developerId, developerEmail, ipAddress, userAgent }) {
  const counts = await getWipePreview(client, developerId);

  // Tenant and organization deletes cascade through the business tables.
  await client.query('DELETE FROM tenants');
  await client.query('DELETE FROM organizations');

  // Rows that are not fully removed by the cascades above.
  await client.query('DELETE FROM trial_signups');
  await client.query('DELETE FROM analytics_visits');
  await client.query('DELETE FROM regions');
  await client.query('DELETE FROM settings');
  await client.query("DELETE FROM backups WHERE scope_type <> 'platform'");
  await client.query('DELETE FROM notifications');
  await client.query('DELETE FROM employee_activity');
  await client.query('DELETE FROM employee_achievements');
  await client.query('DELETE FROM email_verifications');
  await client.query('DELETE FROM password_resets');
  await client.query('DELETE FROM idempotency_keys');

  // Keep only the current developer's login, 2FA, and refresh sessions.
  await client.query('DELETE FROM refresh_tokens WHERE user_id <> $1', [developerId]);
  await client.query('DELETE FROM two_factor_auth WHERE user_id <> $1', [developerId]);
  await client.query('DELETE FROM users WHERE id <> $1', [developerId]);

  // Old audit history is cleared; the wipe itself gets one audit record.
  await client.query('DELETE FROM audit_log');
  await client.query(
    `INSERT INTO audit_log
       (user_id, user_email, tenant_id, action, table_name, record_id,
        new_data, ip_address, user_agent)
     VALUES ($1, $2, NULL, 'wipe_all_data', 'system', NULL, $3, $4, $5)`,
    [
      developerId,
      developerEmail,
      JSON.stringify({ counts }),
      ipAddress || null,
      userAgent || null,
    ]
  );

  // Refuse to commit if something protected disappeared or a core table remains.
  const check = await client.query(
    `SELECT
       (SELECT COUNT(*)::int FROM users WHERE id = $1 AND role = 'developer') AS developer,
       (SELECT COUNT(*)::int FROM users) AS users,
       (SELECT COUNT(*)::int FROM tenants) AS tenants,
       (SELECT COUNT(*)::int FROM organizations) AS organizations,
       (SELECT COUNT(*)::int FROM trial_signups) AS trial_signups,
       (SELECT COUNT(*)::int FROM analytics_visits) AS analytics_visits,
       (SELECT COUNT(*)::int FROM regions) AS regions,
       (SELECT COUNT(*)::int FROM settings) AS settings,
       (SELECT COUNT(*)::int FROM audit_log) AS audit_log`,
    [developerId]
  );
  const c = check.rows[0] || {};
  if (
    c.developer !== 1 ||
    c.users !== 1 ||
    c.tenants !== 0 ||
    c.organizations !== 0 ||
    c.trial_signups !== 0 ||
    c.analytics_visits !== 0 ||
    c.regions !== 0 ||
    c.settings !== 0 ||
    c.audit_log !== 1
  ) {
    throw new Error('wipe_verification_failed');
  }

  return counts;
}

module.exports = {
  WIPE_PHRASES,
  getWipePreview,
  wipeAllData,
};
