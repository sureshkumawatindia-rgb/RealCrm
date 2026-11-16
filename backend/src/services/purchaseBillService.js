const mongoose = require('mongoose');
const PurchaseBill = require('../models/PurchaseBill');
const GoodsReceipt = require('../models/GoodsReceipt');
const PurchaseOrder = require('../models/PurchaseOrder');
const SupplierPayment = require('../models/SupplierPayment');
const StockMove = require('../models/StockMove');
const Organization = require('../models/Organization');
const inventory = require('./inventoryService');
const purchase = require('./purchaseService');
const orders = require('./purchaseOrderService');
const { stateName } = require('../constants/gst');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Purchase (D158; docs/ERP.md section 5): the supplier's bills, purchase returns
// (debit notes) and the payments made to suppliers.
//
// A bill is recorded as the supplier wrote it (their number and date, their GST): it can bring its
// goods into a godown itself (a goods receipt made with it), or name goods receipts already made —
// goods are billed once. Its GST is the input tax the company may claim (ITC), unless marked not
// eligible. Reverse charge: the supplier charges no GST; the company pays it to the government itself
// and claims it back, so the supplier is owed the value before GST.
// A debit note takes back part of a bill (or an amount from the supplier): goods sent back leave the
// godown at the rate of the note (kind purchase_return in the stock ledger).
// What each bill still needs is worked out by purchaseService.settle after every change.

const { EPSILON, q3, orgOf, DAY_MS } = purchase;

function serializeBill(bill, extra = {}) {
  const b = purchase.plain(bill);
  const supplierState = b.supplier?.stateCode || '';
  return {
    id: b._id, kind: b.kind, number: b.number, financialYear: b.financialYear, supplierId: b.supplierId, supplier: { ...b.supplier, state: b.supplier?.state || stateName(supplierState) },
    supplierInvoiceNo: b.supplierInvoiceNo || '', billDate: b.billDate, dueDate: b.dueDate || null, interState: Boolean(b.interState),
    itcEligible: b.itcEligible !== false, reverseCharge: Boolean(b.reverseCharge), items: (b.items || []).map(purchase.serializeLine), totals: b.totals || {},
    payablePaise: b.payablePaise || 0, debitedPaise: b.debitedPaise || 0, paidPaise: b.paidPaise || 0,
    duePaise: b.kind === 'bill' && b.status !== 'cancelled' ? Math.max((b.payablePaise || 0) - (b.debitedPaise || 0) - (b.paidPaise || 0), 0) : 0,
    status: b.status, purchaseOrderId: b.purchaseOrderId || null, goodsReceiptIds: b.goodsReceiptIds || [],
    billId: b.billId || null, billNumber: b.billNumber || '', reason: b.reason || '', godownId: b.godownId || null, returnsGoods: Boolean(b.returnsGoods),
    notes: b.notes || '', cancelledAt: b.cancelledAt || null, cancelReason: b.cancelReason || '', createdByName: b.createdByName || '', createdAt: b.createdAt,
    ...extra,
  };
}

function serializePayment(p, extra = {}) {
  const x = purchase.plain(p);
  return {
    id: x._id, number: x.number, supplierId: x.supplierId, supplierName: x.supplierName || '', paidAt: x.paidAt, amountPaise: x.amountPaise,
    mode: x.mode, reference: x.reference || '', forBillIds: x.forBillIds || [],
    allocations: (x.allocations || []).map((a) => ({ billId: a.billId || null, billNumber: a.billNumber || '', opening: Boolean(a.opening), amountPaise: a.amountPaise })),
    advancePaise: x.advancePaise || 0, notes: x.notes || '', status: x.status, cancelledAt: x.cancelledAt || null, cancelReason: x.cancelReason || '',
    createdByName: x.createdByName || '', createdAt: x.createdAt,
    ...extra,
  };
}

async function billOf(req, id, { kind, session = null } = {}) {
  const bill = mongoose.isValidObjectId(id) ? await PurchaseBill.findOne({ _id: id, organizationId: orgOf(req), ...(kind && { kind }) }).session(session) : null;
  if (!bill) throw httpError(404, 'NOT_FOUND', kind === 'debit_note' ? 'Debit note not found' : 'Bill not found');
  return bill;
}

// The supplier's own bill number, once per supplier (a bill entered twice is the usual mistake).
async function assertNewInvoice(req, supplier, invoiceNo, exceptId) {
  const same = await PurchaseBill.findOne({
    organizationId: orgOf(req), supplierId: supplier._id, kind: 'bill', status: { $ne: 'cancelled' },
    supplierInvoiceNo: new RegExp(`^${purchase.escapeRegex(invoiceNo)}$`, 'i'), ...(exceptId && { _id: { $ne: exceptId } }),
  }).select('number').lean();
  if (same) throw httpError(409, 'DUPLICATE_BILL', `Bill ${invoiceNo} of ${supplier.name} is in already (${same.number}).`, [{ field: 'supplierInvoiceNo', message: String(same._id) }]);
}

// What the supplier is owed for a document: its total, or under reverse charge the value before GST.
const payableOf = (totals, reverseCharge) => (reverseCharge ? totals.taxablePaise + totals.roundOffPaise : totals.grandTotalPaise);

// Lines whose quantity on the bill is not what came in (a soft check: the bill is as the supplier wrote it).
function quantityWarnings(lines, receipts) {
  if (!receipts.length) return [];
  const got = new Map();
  for (const receipt of receipts) for (const line of receipt.items) got.set(`${line.productId}|${line.unit}`, q3((got.get(`${line.productId}|${line.unit}`) || 0) + line.quantity));
  const billed = new Map();
  for (const line of lines) if (line.productId) billed.set(`${line.productId}|${line.unit}`, { name: line.name, unit: line.unit, quantity: q3((billed.get(`${line.productId}|${line.unit}`)?.quantity || 0) + line.quantity) });
  const warnings = [];
  for (const [key, line] of billed) {
    const came = got.get(key) || 0;
    if (Math.abs(came - line.quantity) > EPSILON) warnings.push({ code: 'QUANTITY_DIFFERS', message: `${line.name}: ${line.quantity} ${line.unit} billed, ${came} ${line.unit} came in.` });
  }
  return warnings;
}

// --- bills -------------------------------------------------------------------------------------------

// POST /erp/purchase-bills
async function createBill(req, body) {
  const organizationId = orgOf(req);
  const organization = await Organization.findById(organizationId);
  const supplier = await purchase.supplierOf(req, body.supplierId);
  const invoiceNo = String(body.supplierInvoiceNo || '').trim();
  await assertNewInvoice(req, supplier, invoiceNo);
  const billDate = purchase.documentDate(body.billDate, 'billDate');
  if (body.receiveGoods && body.goodsReceiptIds?.length) throw httpError(422, 'RECEIVE_OR_RECEIPTS', 'Either bring the goods in with this bill, or choose the goods receipts it covers — not both.');
  const receiptIds = [...new Set((body.goodsReceiptIds || []).map(String))];
  const receipts = receiptIds.length ? await GoodsReceipt.find({ organizationId, _id: { $in: receiptIds } }).lean() : [];
  if (receipts.length !== receiptIds.length) throw httpError(404, 'NOT_FOUND', 'Goods receipt not found');
  for (const receipt of receipts) {
    if (String(receipt.supplierId) !== String(supplier._id)) throw httpError(422, 'SUPPLIER_MISMATCH', `${receipt.number} is from ${receipt.supplier?.name}.`);
    if (receipt.status !== 'received') throw httpError(409, 'RECEIPT_CANCELLED', `${receipt.number} is cancelled.`);
    if (receipt.billId) throw httpError(409, 'RECEIPT_BILLED', `${receipt.number} is on another bill already.`);
  }
  const order = body.purchaseOrderId ? await orders.orderOf(req, body.purchaseOrderId) : null;
  if (order && String(order.supplierId) !== String(supplier._id)) throw httpError(422, 'SUPPLIER_MISMATCH', `${order.number} is for ${order.supplier?.name}.`);
  if (body.receiveGoods) await inventory.ensureInventory(organizationId);

  const products = await purchase.productsFor(req, body.items.map((i) => i.productId));
  const lines = body.items.map((item, index) => purchase.lineOf(item, products.get(String(item.productId)), index));
  const reverseCharge = Boolean(body.reverseCharge);
  const supply = purchase.supplyOf(organization, supplier, body.interState);
  const priced = purchase.price(organization, lines, supply, body.roundOffPaise ?? (reverseCharge ? 0 : undefined));
  const payablePaise = payableOf(priced.totals, reverseCharge);
  if (payablePaise <= 0) throw httpError(422, 'BILL_EMPTY', 'The bill comes to nothing: check its lines.');
  const dueDate = body.dueDate ? purchase.dayToDate(body.dueDate) : new Date(billDate.getTime() + (supplier.creditDays || 0) * DAY_MS);
  if (dueDate < billDate) throw httpError(422, 'DUE_BEFORE_BILL', 'The due date cannot be before the bill date.', [{ field: 'dueDate', message: 'before the bill' }]);
  const receivedAt = body.receiveGoods ? purchase.stockMoment(body.receivedOn) : null;

  const result = await purchase.transaction(async (session) => {
    const id = new mongoose.Types.ObjectId();
    const { number, financialYear } = await purchase.numberFor(organizationId, 'bill', billDate, session);
    let goodsReceiptIds = receipts.map((r) => r._id);
    let moves = [];
    if (body.receiveGoods) {
      const goods = priced.items.map((line, index) => ({ line, item: body.items[index] })).filter(({ line }) => line.productId && line.quantity > EPSILON);
      if (!goods.length) throw httpError(422, 'NO_GOODS', 'None of the lines is a product, so no goods come into stock. Turn off "Goods came with this bill".');
      const freshOrder = order ? await orders.orderOf(req, order._id, session) : null;
      if (freshOrder && !orders.OPEN.includes(freshOrder.status)) throw httpError(409, 'ORDER_NOT_OPEN', `${freshOrder.number} is ${freshOrder.status.replace('_', ' ')}: nothing more comes against it.`);
      const godown = await purchase.godownOf(req, body.godownId || freshOrder?.godownId, session);
      const made = await orders.receiveIn(req, {
        supplier, order: freshOrder, godown, at: receivedAt, supplierChallan: invoiceNo, billId: id, madeByBill: true, notes: `With bill ${number}`,
        items: goods.map(({ line, item }) => ({
          productId: line.productId, unit: line.unit, quantity: line.quantity, unitPricePaise: line.quantity > 0 ? line.taxablePaise / line.quantity : 0, gstRatePct: line.gstRatePct,
          poLineId: freshOrder ? item.poLineId : undefined, batchNo: item.batchNo, expiry: item.expiry, serials: item.serials,
        })),
      }, session);
      goodsReceiptIds = [made.receipt._id];
      moves = made.moves;
    } else if (goodsReceiptIds.length) {
      const marked = await GoodsReceipt.updateMany({ organizationId, _id: { $in: goodsReceiptIds }, status: 'received', billId: null }, { $set: { billId: id } }, { session });
      if (marked.modifiedCount !== goodsReceiptIds.length) throw httpError(409, 'RECEIPT_BILLED', 'One of these goods receipts was billed a moment ago. Open the bill again.');
    }
    const [bill] = await PurchaseBill.create([{
      _id: id, organizationId, kind: 'bill', number, financialYear, supplierId: supplier._id, supplier: purchase.snapshotOf(supplier),
      supplierInvoiceNo: invoiceNo, billDate, dueDate, interState: supply.interState, itcEligible: body.itcEligible !== false, reverseCharge,
      items: priced.items, totals: priced.totals, payablePaise, purchaseOrderId: order?._id || receipts[0]?.purchaseOrderId, goodsReceiptIds,
      notes: body.notes || '', status: 'unpaid', ...purchase.creator(req),
    }], { session });
    await purchase.settle(organizationId, supplier._id, session);
    return { bill, moves };
  });
  if (result.moves.length) await inventory.checkLowStock(organizationId, result.moves.map((m) => m.productId));
  await audit(req, { action: 'purchase_bill.created', entityType: 'PurchaseBill', entityId: result.bill._id, changes: { number: result.bill.number, supplierInvoiceNo: invoiceNo, payablePaise } });
  const fresh = await PurchaseBill.findById(result.bill._id).lean();
  return serializeBill(fresh, { warnings: [...supply.warnings, ...quantityWarnings(priced.items, receipts)] });
}

// PATCH /erp/purchase-bills/:id — the supplier's number, the due date, input tax, the note. Amounts
// are not changed: cancel the bill and enter it again (the record stays honest).
async function updateBill(req, id, body) {
  const bill = await billOf(req, id);
  if (bill.status === 'cancelled') throw httpError(409, 'BILL_CANCELLED', `${bill.number} is cancelled.`);
  if (body.supplierInvoiceNo !== undefined && bill.kind === 'bill') {
    const supplier = await purchase.supplierOf(req, bill.supplierId, { active: false });
    await assertNewInvoice(req, supplier, body.supplierInvoiceNo.trim(), bill._id);
    bill.supplierInvoiceNo = body.supplierInvoiceNo.trim();
  }
  if (body.dueDate !== undefined && bill.kind === 'bill') {
    const dueDate = purchase.dayToDate(body.dueDate);
    if (dueDate < bill.billDate) throw httpError(422, 'DUE_BEFORE_BILL', 'The due date cannot be before the bill date.', [{ field: 'dueDate', message: 'before the bill' }]);
    bill.dueDate = dueDate;
  }
  if (body.itcEligible !== undefined) bill.itcEligible = body.itcEligible;
  if (body.notes !== undefined) bill.notes = body.notes;
  await bill.save();
  await audit(req, { action: 'purchase_bill.updated', entityType: 'PurchaseBill', entityId: bill._id, changes: Object.keys(body) });
  return getBill(req, bill._id);
}

// POST /erp/purchase-bills/:id/cancel — goods it brought in go back out; receipts it named can be
// billed again; what was paid on it settles the next bills (or waits as an advance).
async function cancelBill(req, id, { reason = '' } = {}) {
  const organizationId = orgOf(req);
  const result = await purchase.transaction(async (session) => {
    const bill = await billOf(req, id, { kind: 'bill', session });
    if (bill.status === 'cancelled') throw httpError(409, 'ALREADY_CANCELLED', `${bill.number} is cancelled already.`);
    const note = await PurchaseBill.findOne({ organizationId, kind: 'debit_note', billId: bill._id, status: { $ne: 'cancelled' } }).select('number').session(session).lean();
    if (note) throw httpError(409, 'BILL_HAS_NOTES', `Debit note ${note.number} is against ${bill.number}: cancel it first.`);
    const paidPaise = bill.paidPaise || 0;
    const products = [];
    const receipts = await GoodsReceipt.find({ organizationId, billId: bill._id, status: 'received' }).session(session);
    for (const receipt of receipts) {
      if (receipt.madeByBill) products.push(...await orders.cancelReceiptIn(req, receipt, session, `Bill ${bill.number} cancelled`));
      else {
        receipt.billId = undefined;
        await receipt.save({ session });
      }
    }
    bill.status = 'cancelled';
    bill.cancelledAt = new Date();
    bill.cancelReason = reason;
    await bill.save({ session });
    await purchase.settle(organizationId, bill.supplierId, session);
    return { bill, paidPaise, products };
  });
  if (result.products.length) await inventory.checkLowStock(organizationId, result.products);
  await audit(req, { action: 'purchase_bill.cancelled', entityType: 'PurchaseBill', entityId: result.bill._id, changes: { number: result.bill.number, reason } });
  return serializeBill(await PurchaseBill.findById(result.bill._id).lean(), { freedPaise: result.paidPaise });
}

// --- debit notes (purchase returns) ------------------------------------------------------------------------

// POST /erp/debit-notes — against a bill (billId) or the supplier; returnsGoods: the goods go back out.
async function createDebitNote(req, body) {
  const organizationId = orgOf(req);
  const organization = await Organization.findById(organizationId);
  const supplier = await purchase.supplierOf(req, body.supplierId, { active: false });
  const bill = body.billId ? await billOf(req, body.billId, { kind: 'bill' }) : null;
  if (bill && String(bill.supplierId) !== String(supplier._id)) throw httpError(422, 'SUPPLIER_MISMATCH', `${bill.number} is from ${bill.supplier?.name}.`);
  if (bill?.status === 'cancelled') throw httpError(409, 'BILL_CANCELLED', `${bill.number} is cancelled.`);
  const date = purchase.documentDate(body.date, 'date');
  if (bill && date < purchase.indiaStart(purchase.dayOf(bill.billDate))) throw httpError(422, 'NOTE_BEFORE_BILL', 'A debit note cannot be dated before its bill.', [{ field: 'date', message: 'before the bill' }]);
  if (body.returnsGoods) await inventory.ensureInventory(organizationId);
  const products = await purchase.productsFor(req, body.items.map((i) => i.productId));
  const lines = body.items.map((item, index) => purchase.lineOf(item, products.get(String(item.productId)), index));
  const reverseCharge = Boolean(bill?.reverseCharge);
  const supply = purchase.supplyOf(organization, supplier, bill ? bill.interState : body.interState);
  const priced = purchase.price(organization, lines, supply, body.roundOffPaise ?? (reverseCharge ? 0 : undefined));
  const payablePaise = payableOf(priced.totals, reverseCharge);
  if (payablePaise <= 0) throw httpError(422, 'NOTE_EMPTY', 'The debit note comes to nothing: check its lines.');
  if (bill) {
    const earlier = await PurchaseBill.aggregate([
      { $match: { organizationId: purchase.oid(organizationId), kind: 'debit_note', billId: bill._id, status: { $ne: 'cancelled' } } },
      { $group: { _id: null, total: { $sum: '$payablePaise' } } },
    ]);
    const room = bill.payablePaise - (earlier[0]?.total || 0);
    if (payablePaise > room) throw httpError(422, 'NOTE_MORE_THAN_BILL', `Only ${(room / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })} of ${bill.number} is left to take back.`, [{ field: 'items', message: String(room) }]);
  }
  const goods = body.returnsGoods ? priced.items.map((line, index) => ({ line, item: body.items[index], product: products.get(String(line.productId)) })).filter(({ line }) => line.productId && line.quantity > EPSILON) : [];
  if (body.returnsGoods && !goods.length) throw httpError(422, 'NO_GOODS', 'None of the lines is a product, so no goods go back. Turn off "Goods go back".');
  const godown = body.returnsGoods ? await purchase.godownOf(req, body.godownId) : null;
  const at = body.returnsGoods ? purchase.stockMoment(body.date) : null;

  const result = await purchase.transaction(async (session) => {
    const id = new mongoose.Types.ObjectId();
    const { number, financialYear } = await purchase.numberFor(organizationId, 'debit_note', date, session);
    const moves = goods.length ? await inventory.post(organizationId, goods.map(({ line, item, product }) => {
      const factor = purchase.factorOf(product, line.unit) || 1;
      return {
        productId: line.productId, godownId: godown._id, quantity: -q3(line.quantity * factor), kind: 'purchase_return',
        unitCostPaise: line.quantity > 0 ? line.taxablePaise / line.quantity / factor : undefined, batchNo: item.batchNo, serials: item.serials,
        ...(factor !== 1 && { entered: { quantity: line.quantity, unit: line.unit } }),
      };
    }), { session, by: purchase.by(req), ref: { kind: 'purchase', id, number }, group: id, at, note: `${number} · ${supplier.name}` }) : [];
    const [note] = await PurchaseBill.create([{
      _id: id, organizationId, kind: 'debit_note', number, financialYear, supplierId: supplier._id, supplier: purchase.snapshotOf(supplier),
      supplierInvoiceNo: bill?.supplierInvoiceNo || '', billDate: date, interState: supply.interState, itcEligible: bill ? bill.itcEligible !== false : body.itcEligible !== false,
      reverseCharge, items: priced.items, totals: priced.totals, payablePaise, billId: bill?._id, billNumber: bill?.number || '', reason: body.reason || '',
      godownId: godown?._id, returnsGoods: Boolean(goods.length), notes: body.notes || '', status: 'unpaid', ...purchase.creator(req),
    }], { session });
    await purchase.settle(organizationId, supplier._id, session);
    return { note, moves };
  });
  await audit(req, { action: 'debit_note.created', entityType: 'PurchaseBill', entityId: result.note._id, changes: { number: result.note.number, bill: bill?.number, payablePaise } });
  return serializeBill(await PurchaseBill.findById(result.note._id).lean(), { warnings: supply.warnings });
}

// POST /erp/debit-notes/:id/cancel — goods it sent back come back into stock.
async function cancelDebitNote(req, id, { reason = '' } = {}) {
  const organizationId = orgOf(req);
  const note = await purchase.transaction(async (session) => {
    const found = await billOf(req, id, { kind: 'debit_note', session });
    if (found.status === 'cancelled') throw httpError(409, 'ALREADY_CANCELLED', `${found.number} is cancelled already.`);
    const moves = await StockMove.find({ organizationId, 'ref.kind': 'purchase', 'ref.id': found._id, kind: 'purchase_return', reversedBy: null }).session(session);
    if (moves.length) await inventory.reverse(organizationId, moves, { by: purchase.by(req), ref: { kind: 'purchase', id: found._id, number: found.number }, group: new mongoose.Types.ObjectId(), note: 'Debit note cancelled' }, session);
    found.status = 'cancelled';
    found.cancelledAt = new Date();
    found.cancelReason = reason;
    await found.save({ session });
    await purchase.settle(organizationId, found.supplierId, session);
    return found;
  });
  await audit(req, { action: 'debit_note.cancelled', entityType: 'PurchaseBill', entityId: note._id, changes: { number: note.number, reason } });
  return serializeBill(await PurchaseBill.findById(note._id).lean());
}

// --- lists -------------------------------------------------------------------------------------------------

function billsFilter(req, { kind = 'bill', status, supplierId, q, from, to } = {}) {
  const filter = { organizationId: purchase.oid(orgOf(req)), kind, ...purchase.rangeOf('billDate', from, to) };
  if (status === 'due') filter.status = { $in: ['unpaid', 'partly_paid'] };
  else if (status === 'overdue') Object.assign(filter, { status: { $in: ['unpaid', 'partly_paid'] }, dueDate: { $lt: purchase.indiaStart(purchase.today()) } });
  else if (status) filter.status = status;
  else filter.status = { $ne: 'cancelled' };
  if (supplierId) filter.supplierId = purchase.oid(supplierId);
  if (q) {
    const pattern = new RegExp(purchase.escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { supplierInvoiceNo: pattern }, { 'supplier.name': pattern }, { 'supplier.gstin': pattern }, { billNumber: pattern }];
  }
  return filter;
}

// GET /erp/purchase-bills — kind bill | debit_note; status: one, due, overdue (default: not cancelled).
async function listBills(req, query = {}) {
  const { page = 1, limit = 50 } = query;
  const filter = billsFilter(req, query);
  const [items, total, sums] = await Promise.all([
    PurchaseBill.find(filter).sort({ billDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    PurchaseBill.countDocuments(filter),
    PurchaseBill.aggregate([
      { $match: filter },
      { $group: {
        _id: null,
        payablePaise: { $sum: '$payablePaise' },
        duePaise: { $sum: { $cond: [{ $eq: ['$kind', 'bill'] }, { $subtract: ['$payablePaise', { $add: ['$debitedPaise', '$paidPaise'] }] }, 0] } },
        taxablePaise: { $sum: '$totals.taxablePaise' },
        itcPaise: { $sum: { $cond: ['$itcEligible', '$totals.taxPaise', 0] } },
      } },
    ]),
  ]);
  const s = sums[0] || {};
  return {
    items: items.map((b) => serializeBill(b)),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
    summary: { payablePaise: s.payablePaise || 0, duePaise: Math.max(s.duePaise || 0, 0), taxablePaise: s.taxablePaise || 0, itcPaise: s.itcPaise || 0 },
  };
}

// GET /erp/purchase-bills/:id — with its goods receipts, debit notes and the payments that settled it.
async function getBill(req, id) {
  const bill = await billOf(req, id);
  const organizationId = orgOf(req);
  const [receipts, notes, payments, against, order] = await Promise.all([
    GoodsReceipt.find({ organizationId, _id: { $in: bill.goodsReceiptIds || [] } }).select('number receivedAt status valuePaise madeByBill').lean(),
    bill.kind === 'bill' ? PurchaseBill.find({ organizationId, kind: 'debit_note', billId: bill._id }).select('number billDate payablePaise status reason').lean() : [],
    bill.kind === 'bill' ? SupplierPayment.find({ organizationId, status: 'done', 'allocations.billId': bill._id }).sort({ paidAt: 1, createdAt: 1 }).select('number paidAt mode reference allocations').lean() : [],
    bill.kind === 'debit_note' && bill.billId ? PurchaseBill.findById(bill.billId).select('number supplierInvoiceNo').lean() : null,
    bill.purchaseOrderId ? PurchaseOrder.findById(bill.purchaseOrderId).select('number').lean() : null,
  ]);
  return serializeBill(bill, {
    receipts: receipts.map((r) => ({ id: r._id, number: r.number, receivedAt: r.receivedAt, status: r.status, valuePaise: r.valuePaise, madeByBill: Boolean(r.madeByBill) })),
    debitNotes: notes.map((n) => ({ id: n._id, number: n.number, date: n.billDate, payablePaise: n.payablePaise, status: n.status, reason: n.reason || '' })),
    payments: payments.map((p) => ({
      id: p._id, number: p.number, paidAt: p.paidAt, mode: p.mode, reference: p.reference || '',
      amountPaise: (p.allocations || []).filter((a) => String(a.billId) === String(bill._id)).reduce((sum, a) => sum + a.amountPaise, 0),
    })),
    against: against ? { id: against._id, number: against.number, supplierInvoiceNo: against.supplierInvoiceNo || '' } : null,
    purchaseOrder: order ? { id: order._id, number: order.number } : null,
  });
}

const csvCell = (value) => {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const rupees = (paise) => (Number(paise || 0) / 100).toFixed(2);
const STATUS_TEXT = { unpaid: 'Unpaid', partly_paid: 'Partly paid', paid: 'Paid', cancelled: 'Cancelled' };

// GET /erp/purchase-bills.csv — the purchase register: bills and debit notes with their GST, for the CA.
async function registerCsv(req, { from, to } = {}) {
  const filter = { organizationId: orgOf(req), status: { $ne: 'cancelled' }, ...purchase.rangeOf('billDate', from, to) };
  const items = await PurchaseBill.find(filter).sort({ billDate: 1, createdAt: 1 }).limit(20000).lean();
  const rows = [[
    'Date', 'Our number', 'Type', 'Supplier', 'Supplier GSTIN', 'Supplier state', 'Supplier bill number', 'Against bill',
    'Taxable value (Rs)', 'CGST (Rs)', 'SGST/UTGST (Rs)', 'IGST (Rs)', 'Round off (Rs)', 'Total (Rs)', 'Owed to supplier (Rs)', 'Input tax claimable', 'Reverse charge', 'Status',
  ]];
  for (const b of items) {
    const sign = b.kind === 'debit_note' ? -1 : 1;
    const t = b.totals || {};
    rows.push([
      purchase.dayOf(b.billDate), b.number, b.kind === 'debit_note' ? 'Debit note' : 'Bill', b.supplier?.name || '', b.supplier?.gstin || '',
      b.supplier?.state || stateName(b.supplier?.stateCode || ''), b.supplierInvoiceNo || '', b.billNumber || '',
      rupees(sign * t.taxablePaise), rupees(sign * t.cgstPaise), rupees(sign * t.sgstPaise), rupees(sign * t.igstPaise), rupees(sign * t.roundOffPaise),
      rupees(sign * t.grandTotalPaise), rupees(sign * b.payablePaise), b.itcEligible !== false ? 'Yes' : 'No', b.reverseCharge ? 'Yes' : 'No',
      b.kind === 'debit_note' ? '' : STATUS_TEXT[b.status] || b.status,
    ]);
  }
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// --- payments to suppliers -------------------------------------------------------------------------------

// POST /erp/supplier-payments — billIds: the bills it is for (settled first; the rest goes oldest first).
async function createPayment(req, body) {
  const organizationId = orgOf(req);
  const supplier = await purchase.supplierOf(req, body.supplierId, { active: false });
  const paidAt = purchase.documentDate(body.paidOn, 'paidOn');
  const billIds = [...new Set((body.billIds || []).map(String))];
  if (billIds.length) {
    const found = await PurchaseBill.countDocuments({ organizationId, supplierId: supplier._id, kind: 'bill', status: { $ne: 'cancelled' }, _id: { $in: billIds } });
    if (found !== billIds.length) throw httpError(422, 'BILL_NOT_FOUND', 'Choose this supplier\'s own bills.', [{ field: 'billIds', message: 'not found' }]);
  }
  const payment = await purchase.transaction(async (session) => {
    const { number, financialYear } = await purchase.numberFor(organizationId, 'payment', paidAt, session);
    const [made] = await SupplierPayment.create([{
      organizationId, number, financialYear, supplierId: supplier._id, supplierName: supplier.name, paidAt, amountPaise: body.amountPaise,
      mode: body.mode || 'bank', reference: body.reference || '', forBillIds: billIds, notes: body.notes || '', status: 'done', ...purchase.creator(req),
    }], { session });
    await purchase.settle(organizationId, supplier._id, session);
    return made;
  });
  await audit(req, { action: 'supplier_payment.created', entityType: 'SupplierPayment', entityId: payment._id, changes: { number: payment.number, amountPaise: body.amountPaise, mode: payment.mode } });
  return serializePayment(await SupplierPayment.findById(payment._id).lean());
}

// POST /erp/supplier-payments/:id/cancel — the bills it settled are owed again.
async function cancelPayment(req, id, { reason = '' } = {}) {
  const organizationId = orgOf(req);
  const payment = await purchase.transaction(async (session) => {
    const found = mongoose.isValidObjectId(id) ? await SupplierPayment.findOne({ _id: id, organizationId }).session(session) : null;
    if (!found) throw httpError(404, 'NOT_FOUND', 'Payment not found');
    if (found.status === 'cancelled') throw httpError(409, 'ALREADY_CANCELLED', `${found.number} is cancelled already.`);
    found.status = 'cancelled';
    found.cancelledAt = new Date();
    found.cancelReason = reason;
    found.allocations = [];
    found.advancePaise = 0;
    await found.save({ session });
    await purchase.settle(organizationId, found.supplierId, session);
    return found;
  });
  await audit(req, { action: 'supplier_payment.cancelled', entityType: 'SupplierPayment', entityId: payment._id, changes: { number: payment.number, reason } });
  return serializePayment(payment);
}

// GET /erp/supplier-payments
async function listPayments(req, { q = '', supplierId, mode, status, from, to, page = 1, limit = 50 } = {}) {
  const filter = { organizationId: purchase.oid(orgOf(req)), ...purchase.rangeOf('paidAt', from, to) };
  if (supplierId) filter.supplierId = purchase.oid(supplierId);
  if (mode) filter.mode = mode;
  filter.status = status || 'done';
  if (q) {
    const pattern = new RegExp(purchase.escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { supplierName: pattern }, { reference: pattern }];
  }
  const [items, total, sums] = await Promise.all([
    SupplierPayment.find(filter).sort({ paidAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    SupplierPayment.countDocuments(filter),
    SupplierPayment.aggregate([{ $match: filter }, { $group: { _id: null, amountPaise: { $sum: '$amountPaise' }, advancePaise: { $sum: '$advancePaise' } } }]),
  ]);
  return {
    items: items.map((p) => serializePayment(p)),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
    summary: { amountPaise: sums[0]?.amountPaise || 0, advancePaise: sums[0]?.advancePaise || 0 },
  };
}

module.exports = {
  serializeBill, serializePayment, createBill, updateBill, cancelBill, createDebitNote, cancelDebitNote, listBills, getBill, registerCsv,
  createPayment, cancelPayment, listPayments,
};
