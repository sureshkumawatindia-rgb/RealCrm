const express = require('express');
const erpService = require('../services/erpService');
const { requireApp } = require('../services/suiteService');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/permissions');

// agreem360 ERP (Phase 1 of docs/SUITE_10_PHASES_PLAN.md; D156, docs/ERP.md): only for a company
// that turned ERP on (Settings → Apps), and only for members with the ERP module.
const router = express.Router();
router.use(authenticate, requireApp('erp'));

router.get('/summary', requirePermission('erp', 'view'), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json({ success: true, data: await erpService.summary(req) });
});

module.exports = router;
