const express = require('express');
const Joi = require('joi');
const suiteService = require('../services/suiteService');
const { authenticate } = require('../middleware/auth');
const { requireRole } = require('../middleware/permissions');
const validate = require('../middleware/validate');
const { APP_IDS } = require('../constants/suiteProducts');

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

module.exports = router;
