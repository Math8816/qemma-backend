// Supported store countries and their accounting currency.
// The platform can serve Egypt (EGP) and Oman (OMR) stores on one deployment.

const COUNTRIES = {
  EG: {
    code: 'EG',
    country: 'EG',
    nameAr: 'مصر',
    nameEn: 'Egypt',
    flag: '🇪🇬',
    currency: 'EGP',
    currencySymbolAr: 'ج.م',
    currencySymbolEn: 'EGP',
    currencyNameAr: 'الجنيه المصري',
    currencyNameEn: 'Egyptian Pound',
    decimals: 2,
    taxRate: 14,
  },
  OM: {
    code: 'OM',
    country: 'OM',
    nameAr: 'عمان',
    nameEn: 'Oman',
    flag: '🇴🇲',
    currency: 'OMR',
    currencySymbolAr: 'ر.ع',
    currencySymbolEn: 'OMR',
    currencyNameAr: 'الريال العماني',
    currencyNameEn: 'Omani Rial',
    decimals: 3,
    taxRate: 5,
  },
};

const CURRENCY_TO_COUNTRY = {
  EGP: 'EG',
  OMR: 'OM',
};

function normalizeCountry(value) {
  const code = String(value || '').trim().toUpperCase();
  return COUNTRIES[code] ? code : null;
}

function countryByCurrency(currency) {
  const code = String(currency || '').trim().toUpperCase();
  return CURRENCY_TO_COUNTRY[code] || null;
}

function getCountryMeta(country) {
  const code = normalizeCountry(country);
  return code ? COUNTRIES[code] : null;
}

module.exports = {
  COUNTRIES,
  CURRENCY_TO_COUNTRY,
  normalizeCountry,
  countryByCurrency,
  getCountryMeta,
};
