const express = require('express');
const erpService = require('../services/erpService');
const stock = require('../services/stockService');
const { requireApp } = require('../services/suiteService');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/permissions');
const idempotency = require('../middleware/idempotency');
const validate = require('../middleware/validate');
const { idParams } = require('../validators/common');
const { indiaDate } = require('../utils/dates');
const schemas = require('../validators/erp');

// agreem360 ERP (Phase 1 of docs/SUITE_10_PHASES_PLAN.md; D156, D157; docs/ERP.md): only for a
// company that turned ERP on (Settings → Apps). Its home needs the ERP module; its stock (godowns,
// the ledger, entries and reports) the Stock module: view, create entries, edit godowns and
// settings, delete = undo an entry.
const router = express.Router();
router.use(authenticate, requireApp('erp'));
const can = (action) => requirePermission('inventory', action);
const send = (res, data) => res.json({ success: true, data });

router.get('/summary', requirePermission('erp', 'view'), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  send(res, await erpService.summary(req));
});

// --- stock (D157) ---
router.get('/stock', can('view'), validate({ query: schemas.stockList }), async (req, res) => send(res, await stock.summary(req, req.valid.query)));
router.get('/stock/lookup', can('view'), validate({ query: schemas.lookup }), async (req, res) => send(res, await stock.lookup(req, req.valid.query.code)));
router.get('/stock/moves', can('view'), validate({ query: schemas.moveList }), async (req, res) => send(res, await stock.moves(req, req.valid.query)));
router.get('/stock/moves.csv', can('view'), validate({ query: schemas.moveList }), async (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="stock-ledger-${indiaDate()}.csv"`);
  res.type('text/csv; charset=utf-8').send(await stock.movesCsv(req, req.valid.query));
});
router.post('/stock/moves/:id/undo', can('delete'), idempotency, validate({ params: idParams }), async (req, res) => send(res, await stock.undo(req, req.valid.params.id)));
router.post('/stock/opening', can('create'), idempotency, validate({ body: schemas.opening }), async (req, res) => res.status(201).json({ success: true, data: await stock.opening(req, req.body) }));
router.post('/stock/adjust', can('create'), idempotency, validate({ body: schemas.adjust }), async (req, res) => res.status(201).json({ success: true, data: await stock.adjust(req, req.body) }));
router.post('/stock/transfer', can('create'), idempotency, validate({ body: schemas.transfer }), async (req, res) => res.status(201).json({ success: true, data: await stock.transfer(req, req.body) }));
router.post('/stock/count', can('create'), idempotency, validate({ body: schemas.count }), async (req, res) => res.status(201).json({ success: true, data: await stock.count(req, req.body) }));
router.get('/stock/reports/valuation', can('view'), async (req, res) => send(res, await stock.valuation(req)));
router.get('/stock/reports/ageing', can('view'), async (req, res) => send(res, await stock.ageing(req)));
router.get('/stock/reports/expiry', can('view'), validate({ query: schemas.expiry }), async (req, res) => send(res, await stock.expiry(req, req.valid.query)));
router.get('/stock/reports/low', can('view'), async (req, res) => send(res, await stock.low(req)));
router.get('/stock/:productId', can('view'), validate({ params: schemas.productParams }), async (req, res) => send(res, await stock.item(req, req.valid.params.productId)));
router.patch('/stock/:productId', can('edit'), validate({ params: schemas.productParams, body: schemas.settings }), async (req, res) => send(res, await stock.updateSettings(req, req.valid.params.productId, req.body)));

router.get('/godowns', can('view'), async (req, res) => send(res, await stock.listGodowns(req)));
router.post('/godowns', can('edit'), validate({ body: schemas.godownCreate }), async (req, res) => res.status(201).json({ success: true, data: await stock.createGodown(req, req.body) }));
router.patch('/godowns/:id', can('edit'), validate({ params: idParams, body: schemas.godownUpdate }), async (req, res) => send(res, await stock.updateGodown(req, req.valid.params.id, req.body)));
router.post('/godowns/:id/archive', can('edit'), validate({ params: idParams }), async (req, res) => send(res, await stock.archiveGodown(req, req.valid.params.id)));

module.exports = router;
