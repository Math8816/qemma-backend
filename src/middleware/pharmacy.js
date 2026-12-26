// src/middleware/pharmacy.js
// Gate for all pharmacy APIs. Resolves chain vs independent activation.

const { resolvePharmacyAccess } = require('../services/pharmacy/access');

async function requirePharmacy(req, res, next) {
  if (!req.user?.sub) {
    return res.status(401).json({ ok: false, error: 'Authentication required' });
  }

  try {
    const access = await resolvePharmacyAccess(req.user);
    req.pharmacy = access;

    if (!access.allowed) {
      return res.status(403).json({
        ok: false,
        error: 'pharmacy_disabled',
        message: 'وحدة الصيدلية غير مفعّلة لهذا الحساب',
        access,
      });
    }

    return next();
  } catch (err) {
    console.error('requirePharmacy error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
}

module.exports = { requirePharmacy };
