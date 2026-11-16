const express = require('express');
const erpService = require('../services/erpService');
const stock = require('../services/stockService');
const purchase = require('../services/purchaseService');
const purchaseOrders = require('../services/purchaseOrderService');
const purchaseBills = require('../services/purchaseBillService');
const { requireApp } = require('../services/suiteService');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/permissions');
const idempotency = require('../middleware/idempotency');
const validate = require('../middleware/validate');
const { idParams } = require('../validators/common');
const { indiaDate } = require('../utils/dates');
const schemas = require('../validators/erp');
const p = require('../validators/purchase');

// agreem360 ERP (Phase 1 of docs/SUITE_10_PHASES_PLAN.md; D156, D157; docs/ERP.md): only for a
// company that turned ERP on (Settings → Apps). Its home needs the ERP module; its stock (godowns,
// the ledger, entries and reports) the Stock module: view, create entries, edit godowns and
// settings, delete = undo an entry. Purchase (D158: suppliers, purchase orders, goods receipts,
// bills, debit notes, payments) the Purchase module: view, create, edit (and send or close an
// order), delete = cancel a goods receipt, bill, debit note or payment.
const router = express.Router();
router.use(authenticate, requireApp('erp'));
const can = (action) => requirePermission('inventory', action);
const buy = (action) => requirePermission('purchase', action);
const send = (res, data) => res.json({ success: true, data });
const made = (res, data) => res.status(201).json({ success: true, data });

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

// --- purchase (D158) ---
router.get('/purchase/context', buy('view'), async (req, res) => send(res, await purchase.context(req)));
router.get('/purchase/products', buy('view'), validate({ query: p.products }), async (req, res) => send(res, await purchase.products(req, req.valid.query)));
router.get('/suppliers', buy('view'), validate({ query: p.supplierList }), async (req, res) => send(res, await purchase.listSuppliers(req, req.valid.query)));
router.post('/suppliers', buy('create'), idempotency, validate({ body: p.supplierCreate }), async (req, res) => made(res, await purchase.createSupplier(req, req.body)));
router.get('/suppliers/:id', buy('view'), validate({ params: idParams }), async (req, res) => send(res, await purchase.getSupplier(req, req.valid.params.id)));
router.patch('/suppliers/:id', buy('edit'), validate({ params: idParams, body: p.supplierUpdate }), async (req, res) => send(res, await purchase.updateSupplier(req, req.valid.params.id, req.body)));
router.get('/suppliers/:id/ledger', buy('view'), validate({ params: idParams, query: p.ledger }), async (req, res) => send(res, await purchase.ledger(req, req.valid.params.id, req.valid.query)));
router.get('/payables', buy('view'), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  send(res, await purchase.payables(req));
});

router.get('/purchase-orders', buy('view'), validate({ query: p.orderList }), async (req, res) => send(res, await purchaseOrders.listOrders(req, req.valid.query)));
router.post('/purchase-orders', buy('create'), idempotency, validate({ body: p.orderCreate }), async (req, res) => made(res, await purchaseOrders.createOrder(req, req.body)));
router.get('/purchase-orders/:id', buy('view'), validate({ params: idParams }), async (req, res) => send(res, await purchaseOrders.getOrder(req, req.valid.params.id)));
router.patch('/purchase-orders/:id', buy('edit'), validate({ params: idParams, body: p.orderUpdate }), async (req, res) => send(res, await purchaseOrders.updateOrder(req, req.valid.params.id, req.body)));
router.post('/purchase-orders/:id/send', buy('edit'), validate({ params: idParams, body: p.orderSend }), async (req, res) => send(res, await purchaseOrders.sendOrder(req, req.valid.params.id, req.body)));
router.post('/purchase-orders/:id/cancel', buy('edit'), validate({ params: idParams, body: p.reason }), async (req, res) => send(res, await purchaseOrders.cancelOrder(req, req.valid.params.id, req.body)));
router.get('/purchase-orders/:id/pdf', buy('view'), validate({ params: idParams }), async (req, res) => {
  const { buffer, fileName } = await purchaseOrders.pdf(req, req.valid.params.id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(buffer);
});

router.get('/goods-receipts', buy('view'), validate({ query: p.receiptList }), async (req, res) => send(res, await purchaseOrders.listReceipts(req, req.valid.query)));
router.post('/goods-receipts', buy('create'), idempotency, validate({ body: p.receiptCreate }), async (req, res) => made(res, await purchaseOrders.createReceipt(req, req.body)));
router.get('/goods-receipts/:id', buy('view'), validate({ params: idParams }), async (req, res) => send(res, await purchaseOrders.getReceipt(req, req.valid.params.id)));
router.post('/goods-receipts/:id/cancel', buy('delete'), validate({ params: idParams, body: p.reason }), async (req, res) => send(res, await purchaseOrders.cancelReceipt(req, req.valid.params.id, req.body)));

router.get('/purchase-bills', buy('view'), validate({ query: p.billList }), async (req, res) => send(res, await purchaseBills.listBills(req, req.valid.query)));
router.get('/purchase-bills.csv', buy('view'), validate({ query: p.register }), async (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="purchase-register-${indiaDate()}.csv"`);
  res.type('text/csv; charset=utf-8').send(await purchaseBills.registerCsv(req, req.valid.query));
});
router.post('/purchase-bills', buy('create'), idempotency, validate({ body: p.billCreate }), async (req, res) => made(res, await purchaseBills.createBill(req, req.body)));
router.get('/purchase-bills/:id', buy('view'), validate({ params: idParams }), async (req, res) => send(res, await purchaseBills.getBill(req, req.valid.params.id)));
router.patch('/purchase-bills/:id', buy('edit'), validate({ params: idParams, body: p.billUpdate }), async (req, res) => send(res, await purchaseBills.updateBill(req, req.valid.params.id, req.body)));
router.post('/purchase-bills/:id/cancel', buy('delete'), validate({ params: idParams, body: p.reason }), async (req, res) => send(res, await purchaseBills.cancelBill(req, req.valid.params.id, req.body)));
router.post('/debit-notes', buy('create'), idempotency, validate({ body: p.debitNoteCreate }), async (req, res) => made(res, await purchaseBills.createDebitNote(req, req.body)));
router.post('/debit-notes/:id/cancel', buy('delete'), validate({ params: idParams, body: p.reason }), async (req, res) => send(res, await purchaseBills.cancelDebitNote(req, req.valid.params.id, req.body)));

router.get('/supplier-payments', buy('view'), validate({ query: p.paymentList }), async (req, res) => send(res, await purchaseBills.listPayments(req, req.valid.query)));
router.post('/supplier-payments', buy('create'), idempotency, validate({ body: p.paymentCreate }), async (req, res) => made(res, await purchaseBills.createPayment(req, req.body)));
router.post('/supplier-payments/:id/cancel', buy('delete'), validate({ params: idParams, body: p.reason }), async (req, res) => send(res, await purchaseBills.cancelPayment(req, req.valid.params.id, req.body)));

module.exports = router;
