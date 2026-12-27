// src/routes/pharmacy.js
// Pharmacy Lite API entry point.
// /access exposes effective access; every data route below uses requirePharmacy.

const express = require('express');
const { optionalAuth } = require('../middleware/auth');
const { auditMiddleware } = require('../middleware/audit');
const { requirePharmacy } = require('../middleware/pharmacy');
const { resolvePharmacyAccess } = require('../services/pharmacy/access');
const dashboardRouter = require('./pharmacy/dashboard');
const medicinesRouter = require('./pharmacy/medicines');
const ingredientsRouter = require('./pharmacy/ingredients');
const drugCatalogRouter = require('./pharmacy/drugCatalog');
const batchesRouter = require('./pharmacy/batches');

const router = express.Router();

// GET /api/pharmacy/access
// Returns whether the current user can use the pharmacy module and why.
router.get('/access', optionalAuth, async (req, res) => {
  if (!req.user?.sub) {
    return res.status(401).json({ ok: false, error: 'Authentication required' });
  }

  try {
    const access = await resolvePharmacyAccess(req.user);
    return res.json({ ok: true, access });
  } catch (err) {
    console.error('GET /api/pharmacy/access error:', err.message);
    return res.status(500).json({ ok: false, error: 'internal_server_error' });
  }
});

// All pharmacy data routes require effective pharmacy access.
router.use(optionalAuth, requirePharmacy, auditMiddleware);
router.use('/dashboard', dashboardRouter);
router.use('/medicines', medicinesRouter);
router.use('/ingredients', ingredientsRouter);
router.use('/drug-catalog', drugCatalogRouter);
router.use('/batches', batchesRouter);

module.exports = router;
