// Attach the accounting currency of the current store/chain to the request.
// This lets EGP (2 decimals), OMR (3 decimals) and AED (2 decimals) stores share one server.

const { runWithCurrency } = require('../utils/currencyContext');
const {
  resolveTenantCurrency,
  resolveOrganizationCurrency,
  resolvePlatformCurrency,
} = require('../services/currency/currencyService');

async function requestCurrency(req, res, next) {
  try {
    let meta;

    if (req.user?.tenant_id) {
      meta = await resolveTenantCurrency(req.user.tenant_id);
    } else if (req.user?.organization_id) {
      meta = await resolveOrganizationCurrency(req.user.organization_id);
    } else {
      meta = await resolvePlatformCurrency();
    }

    req.currency = meta;
    runWithCurrency(
      { code: meta.currency, decimals: meta.decimals },
      () => next()
    );
  } catch (err) {
    console.error('requestCurrency error:', err.message);
    next(err);
  }
}

module.exports = requestCurrency;
