// Keep serial-based backup tables usable after explicit-id restores.
async function resetAnalyticsVisitsSequence(db) {
  await db.query(
    `SELECT setval(
       pg_get_serial_sequence('public.analytics_visits', 'id'),
       COALESCE((SELECT MAX(id) FROM public.analytics_visits), 0) + 1,
       false
     )`
  );
}

module.exports = { resetAnalyticsVisitsSequence };
