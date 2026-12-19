const express = require('express');
const Joi = require('joi');
const suiteService = require('../services/suiteService');
const { authenticate } = require('../middleware/auth');
const { requireRole } = require('../middleware/permissions');
const validate = require('../middleware/validate');
const { APP_IDS } = require('../constants/suiteProducts');
const sampleCompanies = require('../services/sampleCompanyService');
const { KIND_IDS } = require('../constants/erpSamples');

// The agreem360 apps of this company (D156; docs/SUITE_10_PHASES_PLAN.md): every member sees the
// list (the app switcher); owners and admins turn an app on or off (Settings → Apps).
const router = express.Router();
router.use(authenticate);

const appParams = Joi.object({ id: Joi.string().valid(...APP_IDS).required() });

router.get('/', async (req, res) => {
  res.json({ success: true, data: await suiteService.list(req) });
});
router.post('/:id/on', requireRole('owner', 'admin'), validate({ params: appParams }), async (req, res) => {
  res.json({ success: true, data: await suiteService.turnOn(req, req.valid.params.id), message: 'Turned on' });
});
router.post('/:id/off', requireRole('owner', 'admin'), validate({ params: appParams }), async (req, res) => {
  res.json({ success: true, data: await suiteService.turnOff(req, req.valid.params.id), message: 'Turned off' });
});

// D163: an ERP sample company of a kind of business (owners and admins; they are moved into it), and
// deleting it (its owner, from inside it).
router.post('/erp/sample', requireRole('owner', 'admin'), validate({ body: Joi.object({ kind: Joi.string().valid(...KIND_IDS).required() }) }), async (req, res) => {
  res.status(201).json({ success: true, data: await sampleCompanies.create(req, req.body), message: 'Sample company ready' });
});
router.post('/erp/sample/delete', requireRole('owner'), async (req, res) => {
  res.json({ success: true, data: await sampleCompanies.remove(req), message: 'Sample company deleted' });
});

module.exports = router;
