// Per-request accounting currency precision.
// The platform can host stores in different currencies (EGP=2, OMR=3, AED=2).

const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

function runWithCurrency(context, fn) {
  const code = String(context?.code || '').toUpperCase() || null;
  const decimals = Number.isInteger(context?.decimals) ? context.decimals : null;
  return storage.run({ code, decimals }, fn);
}

function getRequestCurrency() {
  return storage.getStore() || null;
}

module.exports = {
  runWithCurrency,
  getRequestCurrency,
};
