const express = require('express');
const erpService = require('../services/erpService');
const stock = require('../services/stockService');
const purchase = require('../services/purchaseService');
const purchaseOrders = require('../services/purchaseOrderService');
const purchaseBills = require('../services/purchaseBillService');
const sales = require('../services/salesService');
const priceLists = require('../services/priceListService');
const invoices = require('../services/invoiceService');
const books = require('../services/booksService');
const bookReports = require('../services/booksReportsService');
const gstReturns = require('../services/gstReturnsService');
const bankRec = require('../services/bankRecService');
const production = require('../services/productionService');
const { requireApp } = require('../services/suiteService');
const { authenticate } = require('../middleware/auth');
const { requirePermission, requireRole } = require('../middleware/permissions');
const idempotency = require('../middleware/idempotency');
const validate = require('../middleware/validate');
const { idParams } = require('../validators/common');
const { indiaDate } = require('../utils/dates');
const schemas = require('../validators/erp');
const p = require('../validators/purchase');
const s = require('../validators/sales');
const b = require('../validators/books');
const m = require('../validators/production');

// agreem360 ERP (Phase 1 of docs/SUITE_10_PHASES_PLAN.md; D156, D157; docs/ERP.md): only for a
// company that turned ERP on (Settings → Apps). Its home needs the ERP module; its stock (godowns,
// the ledger, entries and reports) the Stock module: view, create entries, edit godowns and
// settings, delete = undo an entry. Purchase (D158: suppliers, purchase orders, goods receipts,
// bills, debit notes, payments) the Purchase module: view, create, edit (and send or close an
// order), delete = cancel a goods receipt, bill, debit note or payment. Sales (D159: the counter bill,
// delivery challans, sales returns, price lists) the Sales module: delete = cancel a challan. Accounts
// (D160: ledgers, vouchers, expenses, the statements, GST summaries, bank reconciliation) the ERP
// accounts module (books): delete = cancel a voucher entered by hand. Manufacturing (D162: bills of
// materials, production orders) the Manufacturing module: create = plan, issue raw material and finish;
// edit = change or archive a BOM; delete = cancel a production order (a finished one: undo it).
const router = express.Router();
router.use(authenticate, requireApp('erp'));
const can = (action) => requirePermission('inventory', action);
const buy = (action) => requirePermission('purchase', action);
const sell = (action) => requirePermission('sales', action);
const keep = (action) => requirePermission('books', action);
const make = (action) => requirePermission('manufacturing', action);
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

// --- sales (D159) ---
// A customer's price list, for the quotation editor: any member of a company with ERP on.
router.get('/price-lists/for', validate({ query: s.priceListFor }), async (req, res) => send(res, await priceLists.forRequest(req, req.valid.query)));
router.get('/price-lists', sell('view'), async (req, res) => send(res, await priceLists.list(req)));
router.post('/price-lists', sell('edit'), validate({ body: s.priceListCreate }), async (req, res) => made(res, await priceLists.create(req, req.body)));
router.get('/price-lists/:id', sell('view'), validate({ params: idParams }), async (req, res) => send(res, await priceLists.get(req, req.valid.params.id)));
router.patch('/price-lists/:id', sell('edit'), validate({ params: idParams, body: s.priceListUpdate }), async (req, res) => send(res, await priceLists.update(req, req.valid.params.id, req.body)));
router.post('/price-lists/:id/items', sell('edit'), validate({ params: idParams, body: s.priceListItem }), async (req, res) => send(res, await priceLists.setItem(req, req.valid.params.id, req.body)));
router.post('/price-lists/:id/customers', sell('edit'), validate({ params: idParams, body: s.priceListCustomer }), async (req, res) => send(res, await priceLists.setCustomer(req, req.valid.params.id, req.body)));

router.get('/sales/context', sell('view'), async (req, res) => send(res, await sales.context(req)));
router.get('/sales/products', sell('view'), validate({ query: s.products }), async (req, res) => send(res, await sales.products(req, req.valid.query)));
router.get('/sales/customers', sell('view'), validate({ query: s.customers }), async (req, res) => send(res, await sales.customers(req, req.valid.query)));
router.get('/counter', sell('view'), validate({ query: s.counterList }), async (req, res) => send(res, await sales.counterSales(req, req.valid.query)));
router.post('/counter', sell('create'), idempotency, validate({ body: s.counter }), async (req, res) => made(res, await sales.counterSale(req, req.body)));
// A bill's tax invoice or credit note as a PDF, for whoever sells (the CRM's own route needs its sales pages).
router.get('/invoices/:id/pdf', sell('view'), validate({ params: idParams }), async (req, res) => {
  const { buffer, fileName } = await invoices.pdf(req, req.valid.params.id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(buffer);
});

router.get('/challans', sell('view'), validate({ query: s.challanList }), async (req, res) => send(res, await sales.listChallans(req, req.valid.query)));
router.post('/challans', sell('create'), idempotency, validate({ body: s.challanCreate }), async (req, res) => made(res, await sales.createChallan(req, req.body)));
router.get('/challans/:id', sell('view'), validate({ params: idParams }), async (req, res) => send(res, await sales.getChallan(req, req.valid.params.id)));
router.post('/challans/:id/return', sell('create'), idempotency, validate({ params: idParams, body: s.challanReturn }), async (req, res) => send(res, await sales.returnChallan(req, req.valid.params.id, req.body)));
router.post('/challans/:id/invoice', sell('create'), idempotency, validate({ params: idParams, body: s.challanInvoice }), async (req, res) => send(res, await sales.invoiceChallan(req, req.valid.params.id, req.body)));
router.post('/challans/:id/cancel', sell('delete'), validate({ params: idParams, body: s.reason }), async (req, res) => send(res, await sales.cancelChallan(req, req.valid.params.id, req.body)));
router.get('/challans/:id/pdf', sell('view'), validate({ params: idParams }), async (req, res) => {
  const { buffer, fileName } = await sales.challanPdf(req, req.valid.params.id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(buffer);
});

router.get('/returns/invoices', sell('view'), validate({ query: s.returnInvoices }), async (req, res) => send(res, await sales.invoicesForReturn(req, req.valid.query)));
router.get('/returns/invoice/:id', sell('view'), validate({ params: idParams }), async (req, res) => send(res, await sales.invoiceForReturn(req, req.valid.params.id)));
router.get('/returns', sell('view'), validate({ query: s.returnList }), async (req, res) => send(res, await sales.listReturns(req, req.valid.query)));
// A return makes a credit note: owners and admins, as the CRM's credit notes (routes/invoices.js).
router.post('/returns', sell('create'), requireRole('owner', 'admin'), idempotency, validate({ body: s.returnCreate }), async (req, res) => made(res, await sales.createReturn(req, req.body)));
router.get('/returns/:id', sell('view'), validate({ params: idParams }), async (req, res) => send(res, await sales.getReturn(req, req.valid.params.id)));

// --- accounts (D160) ---
const csv = (res, name, body) => {
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.type('text/csv; charset=utf-8').send(body);
};
router.get('/books/ledgers', keep('view'), validate({ query: b.ledgerList }), async (req, res) => send(res, await books.listLedgers(req, req.valid.query)));
router.post('/books/ledgers', keep('edit'), validate({ body: b.ledgerCreate }), async (req, res) => made(res, await books.createLedger(req, req.body)));
router.patch('/books/ledgers/:id', keep('edit'), validate({ params: idParams, body: b.ledgerUpdate }), async (req, res) => send(res, await books.updateLedger(req, req.valid.params.id, req.body)));
router.get('/books/ledgers/:id/statement', keep('view'), validate({ params: idParams, query: b.period }), async (req, res) => send(res, await books.statement(req, req.valid.params.id, req.valid.query)));
router.get('/books/vouchers', keep('view'), validate({ query: b.voucherList }), async (req, res) => send(res, await books.listVouchers(req, req.valid.query)));
router.post('/books/vouchers', keep('create'), idempotency, validate({ body: b.voucherCreate }), async (req, res) => made(res, await books.createVoucher(req, req.body)));
router.get('/books/vouchers/:id', keep('view'), validate({ params: idParams }), async (req, res) => send(res, await books.getVoucher(req, req.valid.params.id)));
router.post('/books/vouchers/:id/cancel', keep('delete'), validate({ params: idParams, body: b.reason }), async (req, res) => send(res, await books.cancelVoucher(req, req.valid.params.id, req.body)));
router.post('/books/expenses', keep('create'), idempotency, validate({ body: b.expenseCreate }), async (req, res) => made(res, await books.createExpense(req, req.body)));
router.get('/books/trial-balance', keep('view'), validate({ query: b.asOf }), async (req, res) => send(res, await bookReports.trialBalance(req, req.valid.query)));
router.get('/books/profit-loss', keep('view'), validate({ query: b.period }), async (req, res) => send(res, await bookReports.profitAndLoss(req, req.valid.query)));
router.get('/books/balance-sheet', keep('view'), validate({ query: b.asOf }), async (req, res) => send(res, await bookReports.balanceSheet(req, req.valid.query)));
router.get('/books/outstanding', keep('view'), validate({ query: b.outstanding }), async (req, res) => send(res, await bookReports.outstanding(req, req.valid.query)));
router.get('/books/gstr1', keep('view'), validate({ query: b.month }), async (req, res) => send(res, await gstReturns.gstr1(req, req.valid.query)));
router.get('/books/gstr1.csv', keep('view'), validate({ query: b.gstr1Csv }), async (req, res) => csv(res, `gstr1-${req.valid.query.table}-${req.valid.query.month || 'month'}.csv`, await gstReturns.gstr1Csv(req, req.valid.query)));
router.get('/books/gstr3b', keep('view'), validate({ query: b.month }), async (req, res) => send(res, await gstReturns.gstr3b(req, req.valid.query)));
router.get('/books/itc', keep('view'), validate({ query: b.month }), async (req, res) => send(res, await gstReturns.itcRegister(req, req.valid.query)));
router.get('/books/bank', keep('view'), async (req, res) => send(res, await bankRec.bankLedgers(req)));
router.get('/books/bank/:id', keep('view'), validate({ params: idParams, query: b.period }), async (req, res) => send(res, await bankRec.reconcile(req, req.valid.params.id, req.valid.query)));
router.post('/books/bank/:id/statement', keep('create'), validate({ params: idParams, body: b.bankStatement }), async (req, res) => made(res, await bankRec.importStatement(req, req.valid.params.id, req.body)));
router.post('/books/bank/lines/:id/match', keep('edit'), validate({ params: idParams, body: b.bankMatch }), async (req, res) => send(res, await bankRec.match(req, req.valid.params.id, req.body)));
router.post('/books/bank/lines/:id/unmatch', keep('edit'), validate({ params: idParams }), async (req, res) => send(res, await bankRec.setState(req, req.valid.params.id, 'open')));
router.post('/books/bank/lines/:id/ignore', keep('edit'), validate({ params: idParams }), async (req, res) => send(res, await bankRec.setState(req, req.valid.params.id, 'ignored')));
router.post('/books/bank/lines/:id/voucher', keep('create'), idempotency, validate({ params: idParams, body: b.bankVoucher }), async (req, res) => made(res, await bankRec.voucherFor(req, req.valid.params.id, req.body)));

// --- manufacturing (D162) ---
router.get('/production/context', make('view'), async (req, res) => send(res, await production.context(req)));
router.get('/production/products', make('view'), validate({ query: m.products }), async (req, res) => send(res, await production.products(req, req.valid.query)));
router.get('/boms', make('view'), validate({ query: m.bomList }), async (req, res) => send(res, await production.listBoms(req, req.valid.query)));
router.post('/boms', make('create'), idempotency, validate({ body: m.bomCreate }), async (req, res) => made(res, await production.createBom(req, req.body)));
router.get('/boms/:id', make('view'), validate({ params: idParams }), async (req, res) => send(res, await production.getBom(req, req.valid.params.id)));
router.patch('/boms/:id', make('edit'), validate({ params: idParams, body: m.bomUpdate }), async (req, res) => send(res, await production.updateBom(req, req.valid.params.id, req.body)));
router.get('/production', make('view'), validate({ query: m.orderList }), async (req, res) => send(res, await production.listOrders(req, req.valid.query)));
router.post('/production', make('create'), idempotency, validate({ body: m.orderCreate }), async (req, res) => made(res, await production.createOrder(req, req.body)));
router.get('/production/:id', make('view'), validate({ params: idParams }), async (req, res) => send(res, await production.getOrder(req, req.valid.params.id)));
router.post('/production/:id/issue', make('create'), idempotency, validate({ params: idParams, body: m.issue }), async (req, res) => send(res, await production.issue(req, req.valid.params.id, req.body)));
router.post('/production/:id/finish', make('create'), idempotency, validate({ params: idParams, body: m.finish }), async (req, res) => send(res, await production.finish(req, req.valid.params.id, req.body)));
router.post('/production/:id/cancel', make('delete'), validate({ params: idParams, body: m.reason }), async (req, res) => send(res, await production.cancel(req, req.valid.params.id, req.body)));

module.exports = router;
