// src/services/treasuryDefaults.js
const DEFAULT_ACCOUNT_NAME = 'الخزينة الرئيسية';

async function ensureDefaultTreasury(client, tenantId) {
  if (!client || !tenantId) return null;

  const { rows } = await client.query(
    `INSERT INTO public.treasury_accounts
       (tenant_id, name, type, opening_balance, current_balance, min_balance, notes)
     SELECT $1, $2, 'cash', 0, 0, 0, 'created automatically at signup'
     WHERE NOT EXISTS (
       SELECT 1 FROM public.treasury_accounts
        WHERE tenant_id = $1 AND type = 'cash' AND is_active = true
     )
     RETURNING id, name`,
    [tenantId, DEFAULT_ACCOUNT_NAME]
  );

  return rows[0] || null;
}

module.exports = { ensureDefaultTreasury, DEFAULT_ACCOUNT_NAME };