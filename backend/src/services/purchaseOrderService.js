const mongoose = require('mongoose');
const PurchaseOrder = require('../models/PurchaseOrder');
const GoodsReceipt = require('../models/GoodsReceipt');
const PurchaseBill = require('../models/PurchaseBill');
const StockMove = require('../models/StockMove');
const Product = require('../models/Product');
const Godown = require('../models/Godown');
const Organization = require('../models/Organization');
const inventory = require('./inventoryService');
const purchase = require('./purchaseService');
const { sellerOf } = require('./quotationService');
const { renderDocumentPdf, day: pdfDay } = require('./quotationPdf');
const { priceDocument } = require('../utils/gst');
const { formatRupees } = require('../utils/money');
const signedLink = require('../utils/signedLink');
const env = require('../config/env');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Purchase (D158; docs/ERP.md section 5): purchase orders and the goods that come in.
//
// A purchase order asks a supplier for goods at agreed rates, with GST as they will charge it; it is
// sent as a PDF link (on WhatsApp, from the person's own phone). Goods come into a godown against an
// order (all of it or a part, as many times as they come) or without one: every line of a goods
// receipt is a "receipt" line in the stock ledger at its rate before GST (the GST is claimed back as
// input tax, so it is not the stock's cost), and the product's usual buying rate becomes that rate.
// A receipt is undone by cancelling it (its stock goes back out — not once it has been sold).

const { EPSILON, q3, orgOf } = purchase;
const OPEN = ['open', 'sent', 'partly_received'];
const LINK_PURPOSE = 'purchase-order';
const shareUrlOf = (order) => `${env.publicUrl}/po/${signedLink.sign(LINK_PURPOSE, order._id)}`;
const fileNameOf = (order) => `${String(order.number).replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;

// --- purchase orders ------------------------------------------------------------------------------

// Where an order stands from what came in against it (closed and cancelled stay as they are).
function receivingStatus(order) {
  if (['cancelled', 'closed'].includes(order.status)) return order.status;
  const goods = order.items.filter((line) => line.productId);
  const any = goods.some((line) => (line.receivedQty || 0) > EPSILON);
  if (!any) return order.sentAt ? 'sent' : 'open';
  return goods.every((line) => (line.receivedQty || 0) + EPSILON >= line.quantity) ? 'received' : 'partly_received';
}

function receivedShare(order) {
  const goods = order.items.filter((line) => line.productId && line.quantity > 0);
  if (!goods.length) return 0;
  const ordered = goods.reduce((sum, line) => sum + line.quantity, 0);
  const got = goods.reduce((sum, line) => sum + Math.min(line.receivedQty || 0, line.quantity), 0);
  return Math.round((got / ordered) * 100);
}

function serializeOrder(order, extra = {}) {
  const o = purchase.plain(order);
  return {
    id: o._id, number: o.number, financialYear: o.financialYear, supplierId: o.supplierId, supplier: o.supplier || {}, godownId: o.godownId || null,
    orderDate: o.orderDate, expectedDate: o.expectedDate || null, interState: Boolean(o.interState),
    items: (o.items || []).map((line) => ({ ...purchase.serializeLine(line), leftQty: line.productId ? Math.max(q3(line.quantity - (line.receivedQty || 0)), 0) : 0 })),
    totals: o.totals || {}, terms: o.terms || '', notes: o.notes || '', status: o.status, receivedPct: receivedShare(o),
    sentAt: o.sentAt || null, cancelledAt: o.cancelledAt || null, closedAt: o.closedAt || null, cancelReason: o.cancelReason || '',
    createdByName: o.createdByName || '', createdAt: o.createdAt,
    ...extra,
  };
}

async function orderOf(req, id, session = null) {
  const order = mongoose.isValidObjectId(id) ? await PurchaseOrder.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!order) throw httpError(404, 'NOT_FOUND', 'Purchase order not found');
  return order;
}

// The priced lines of an order for a supplier (the usual buying rate when no rate is typed).
async function pricedLines(req, organization, supplier, items) {
  const products = await purchase.productsFor(req, items.map((i) => i.productId));
  const lines = items.map((item, index) => {
    const line = purchase.lineOf(item, products.get(String(item.productId)), index);
    if (line.quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', `Line ${index + 1}: enter a quantity above zero.`, [{ field: `items.${index}.quantity`, message: 'required' }]);
    return line;
  });
  const supply = purchase.supplyOf(organization, supplier);
  return { supply, ...purchase.price(organization, lines, supply) };
}

// The terms of the company's last purchase order, for the next one.
async function lastTerms(req) {
  const last = await PurchaseOrder.findOne({ organizationId: orgOf(req), terms: { $gt: '' } }).sort({ createdAt: -1 }).select('terms').lean();
  return last?.terms || '';
}

// POST /erp/purchase-orders
async function createOrder(req, body) {
  const organization = await Organization.findById(orgOf(req));
  const supplier = await purchase.supplierOf(req, body.supplierId);
  const godown = body.godownId ? await purchase.godownOf(req, body.godownId) : null;
  const priced = await pricedLines(req, organization, supplier, body.items);
  const orderDate = purchase.documentDate(body.orderDate, 'orderDate');
  const expectedDate = body.expectedDate ? purchase.dayToDate(body.expectedDate) : undefined;
  if (expectedDate && expectedDate < orderDate) throw httpError(422, 'EXPECTED_BEFORE_ORDER', 'The delivery date cannot be before the order date.', [{ field: 'expectedDate', message: 'before the order' }]);
  const terms = body.terms ?? await lastTerms(req);
  const order = await purchase.transaction(async (session) => {
    const { number, financialYear } = await purchase.numberFor(orgOf(req), 'po', orderDate, session);
    const [made] = await PurchaseOrder.create([{
      organizationId: orgOf(req), number, financialYear, supplierId: supplier._id, supplier: purchase.snapshotOf(supplier), godownId: godown?._id,
      orderDate, expectedDate, interState: priced.supply.interState, items: priced.items, totals: priced.totals, terms, notes: body.notes || '',
      status: 'open', ...purchase.creator(req),
    }], { session });
    return made;
  });
  await audit(req, { action: 'purchase_order.created', entityType: 'PurchaseOrder', entityId: order._id, changes: { number: order.number, supplier: supplier.name } });
  return serializeOrder(order, { warnings: priced.supply.warnings, shareUrl: shareUrlOf(order) });
}

// PATCH /erp/purchase-orders/:id — while nothing has come against it.
async function updateOrder(req, id, body) {
  const order = await orderOf(req, id);
  if (!['open', 'sent'].includes(order.status) || order.items.some((line) => (line.receivedQty || 0) > EPSILON)) {
    throw httpError(409, 'ORDER_LOCKED', `Goods have come against ${order.number} (or it is closed), so it cannot be changed. Close it and make a new one.`);
  }
  const organization = await Organization.findById(orgOf(req));
  const supplier = await purchase.supplierOf(req, body.supplierId || order.supplierId);
  if (body.items || body.supplierId) {
    const items = body.items || order.items.map((line) => purchase.plain(line));
    const priced = await pricedLines(req, organization, supplier, items);
    Object.assign(order, { supplierId: supplier._id, supplier: purchase.snapshotOf(supplier), interState: priced.supply.interState, items: priced.items, totals: priced.totals });
  }
  if (body.godownId !== undefined) order.godownId = body.godownId ? (await purchase.godownOf(req, body.godownId))._id : undefined;
  if (body.orderDate) order.orderDate = purchase.documentDate(body.orderDate, 'orderDate');
  if (body.expectedDate !== undefined) order.expectedDate = body.expectedDate ? purchase.dayToDate(body.expectedDate) : undefined;
  if (order.expectedDate && order.expectedDate < order.orderDate) throw httpError(422, 'EXPECTED_BEFORE_ORDER', 'The delivery date cannot be before the order date.', [{ field: 'expectedDate', message: 'before the order' }]);
  for (const key of ['terms', 'notes']) if (body[key] !== undefined) order[key] = body[key];
  await order.save();
  await audit(req, { action: 'purchase_order.updated', entityType: 'PurchaseOrder', entityId: order._id, changes: Object.keys(body) });
  return serializeOrder(order, { shareUrl: shareUrlOf(order) });
}

// The message for the supplier, in the person's language, with the PDF link.
function messageFor(order, organization, supplierName, lang) {
  const total = formatRupees(order.totals?.grandTotalPaise);
  const by = order.expectedDate ? pdfDay(order.expectedDate) : '';
  const link = shareUrlOf(order);
  if (lang === 'hi') {
    return [`नमस्ते ${supplierName},`, `हमारा परचेज़ ऑर्डर ${order.number} (${total}) भेज रहे हैं।`, by ? `कृपया ${by} तक माल भेजें।` : '', `PDF: ${link}`, `— ${organization?.name || ''}`].filter(Boolean).join('\n');
  }
  return [`Namaste ${supplierName},`, `Please find our purchase order ${order.number} for ${total}.`, by ? `Please deliver by ${by}.` : '', `PDF: ${link}`, `— ${organization?.name || ''}`].filter(Boolean).join('\n');
}

// POST /erp/purchase-orders/:id/send — marks it sent; the link and the WhatsApp message to send it with.
async function sendOrder(req, id, { lang = 'en' } = {}) {
  const order = await orderOf(req, id);
  if (order.status === 'cancelled') throw httpError(409, 'ORDER_CANCELLED', `${order.number} is cancelled.`);
  const [organization, supplier] = await Promise.all([Organization.findById(orgOf(req)), purchase.supplierOf(req, order.supplierId, { active: false })]);
  order.sentAt = new Date();
  order.status = receivingStatus(order);
  await order.save();
  const phone = supplier.phone || order.supplier?.phone || '';
  const text = messageFor(order, organization, supplier.contactPerson || supplier.name, lang);
  await audit(req, { action: 'purchase_order.sent', entityType: 'PurchaseOrder', entityId: order._id, changes: { number: order.number } });
  return {
    order: serializeOrder(order, { shareUrl: shareUrlOf(order) }),
    link: shareUrlOf(order),
    phone,
    text,
    whatsappUrl: `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`,
  };
}

// POST /erp/purchase-orders/:id/cancel — nothing came: cancelled; part came: closed (the rest will not).
async function cancelOrder(req, id, { reason = '' } = {}) {
  const order = await orderOf(req, id);
  if (['cancelled', 'closed', 'received'].includes(order.status)) throw httpError(409, 'ORDER_NOT_OPEN', `${order.number} is ${order.status.replace('_', ' ')} already.`);
  const any = order.items.some((line) => (line.receivedQty || 0) > EPSILON);
  if (any) {
    order.status = 'closed';
    order.closedAt = new Date();
  } else {
    order.status = 'cancelled';
    order.cancelledAt = new Date();
  }
  order.cancelReason = reason;
  await order.save();
  await audit(req, { action: any ? 'purchase_order.closed' : 'purchase_order.cancelled', entityType: 'PurchaseOrder', entityId: order._id, changes: { number: order.number, reason } });
  return serializeOrder(order);
}

// GET /erp/purchase-orders — q: number or supplier; status: one, or pending (still to come).
async function listOrders(req, { q = '', status, supplierId, from, to, page = 1, limit = 50 } = {}) {
  const filter = { organizationId: orgOf(req), ...purchase.rangeOf('orderDate', from, to) };
  if (status === 'pending') filter.status = { $in: OPEN };
  else if (status) filter.status = status;
  if (supplierId) filter.supplierId = supplierId;
  if (q) {
    const pattern = new RegExp(purchase.escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { 'supplier.name': pattern }];
  }
  const [items, total] = await Promise.all([
    PurchaseOrder.find(filter).sort({ orderDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    PurchaseOrder.countDocuments(filter),
  ]);
  return {
    items: items.map((o) => ({
      id: o._id, number: o.number, supplierId: o.supplierId, supplierName: o.supplier?.name || '', orderDate: o.orderDate, expectedDate: o.expectedDate || null,
      totalPaise: o.totals?.grandTotalPaise || 0, lines: (o.items || []).length, status: o.status, receivedPct: receivedShare(o), sentAt: o.sentAt || null,
      late: Boolean(o.expectedDate && OPEN.includes(o.status) && new Date(o.expectedDate) < purchase.indiaStart(purchase.today())),
    })),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
  };
}

// GET /erp/purchase-orders/:id — with its goods receipts and bills.
async function getOrder(req, id) {
  const order = await orderOf(req, id);
  const [receipts, bills, godown] = await Promise.all([
    GoodsReceipt.find({ organizationId: orgOf(req), purchaseOrderId: order._id }).sort({ receivedAt: 1 }).select('number receivedAt status valuePaise billId').lean(),
    PurchaseBill.find({ organizationId: orgOf(req), purchaseOrderId: order._id, kind: 'bill' }).sort({ billDate: 1 }).select('number supplierInvoiceNo billDate status payablePaise').lean(),
    order.godownId ? Godown.findById(order.godownId).select('name').lean() : null,
  ]);
  return serializeOrder(order, {
    shareUrl: shareUrlOf(order),
    godown: godown ? { id: godown._id, name: godown.name } : null,
    receipts: receipts.map((r) => ({ id: r._id, number: r.number, receivedAt: r.receivedAt, status: r.status, valuePaise: r.valuePaise, billed: Boolean(r.billId) })),
    bills: bills.map((b) => ({ id: b._id, number: b.number, supplierInvoiceNo: b.supplierInvoiceNo, billDate: b.billDate, status: b.status, payablePaise: b.payablePaise })),
  });
}

// --- the PDF and the supplier's link ----------------------------------------------------------------

async function pdfFor(order) {
  const organization = await Organization.findById(order.organizationId);
  const supply = purchase.supplyOf(organization, order.supplier, order.interState);
  const lines = order.items.map((line) => purchase.plain(line));
  const { totals: { byRate } } = priceDocument(lines, supply, { roundOff: false });
  const godown = order.godownId ? await Godown.findById(order.godownId).select('name address').lean() : null;
  const deliverTo = godown ? `Deliver to: ${godown.name}${godown.address ? `, ${godown.address}` : ''}` : '';
  const buffer = await renderDocumentPdf({
    organization,
    info: { title: `Purchase order ${order.number}` },
    title: 'PURCHASE ORDER',
    meta: [`No. ${order.number}`, `Date: ${pdfDay(order.orderDate)}`, order.expectedDate ? `Deliver by: ${pdfDay(order.expectedDate)}` : ''],
    seller: sellerOf(organization),
    partyLabel: 'SUPPLIER',
    assumedNote: 'Supplier\'s state not known: your state assumed',
    billTo: order.supplier || {},
    supply,
    items: lines,
    totals: { ...purchase.plain(order.totals), byRate },
    bank: false,
    terms: order.terms,
    notes: [deliverTo, order.notes].filter(Boolean).join('\n'),
    notesTitle: 'Delivery',
    link: shareUrlOf(order),
    watermark: order.status === 'cancelled' ? 'CANCELLED' : '',
  });
  return { buffer, fileName: fileNameOf(order) };
}

// GET /erp/purchase-orders/:id/pdf
async function pdf(req, id) {
  return pdfFor(await orderOf(req, id));
}

// GET /po/<signed id> (the supplier's link, no sign-in): the PDF, or null.
async function sharedPdf(token) {
  const id = signedLink.verify(LINK_PURPOSE, token);
  const order = id ? await PurchaseOrder.findById(id) : null;
  return order ? pdfFor(order) : null;
}

// --- goods receipts -----------------------------------------------------------------------------------

function serializeReceipt(receipt, extra = {}) {
  const r = purchase.plain(receipt);
  return {
    id: r._id, number: r.number, financialYear: r.financialYear, supplierId: r.supplierId, supplier: r.supplier || {},
    purchaseOrderId: r.purchaseOrderId || null, purchaseOrderNumber: r.purchaseOrderNumber || '', godownId: r.godownId, receivedAt: r.receivedAt,
    supplierChallan: r.supplierChallan || '', items: (r.items || []).map(purchase.serializeLine), valuePaise: r.valuePaise || 0, notes: r.notes || '',
    status: r.status, billId: r.billId || null, madeByBill: Boolean(r.madeByBill), cancelledAt: r.cancelledAt || null, cancelReason: r.cancelReason || '',
    createdByName: r.createdByName || '', createdAt: r.createdAt,
    ...extra,
  };
}

// Goods into a godown, in the caller's transaction: the receipt, its stock lines (kind receipt) and
// the order's lines. items: [{ poLineId?, productId?, quantity, unit?, unitPricePaise?, gstRatePct?,
// batchNo?, expiry?, serials? }] — a line of the order takes its product, unit and rate from it.
async function receiveIn(req, { supplier, order = null, godown, at, supplierChallan = '', items, notes = '', billId, madeByBill = false }, session) {
  const organizationId = orgOf(req);
  const organization = await Organization.findById(organizationId).session(session);
  const resolved = items.map((item, index) => {
    if (!item.poLineId) return { item, poLine: null, index };
    if (!order) throw httpError(422, 'ORDER_REQUIRED', `Line ${index + 1}: no purchase order chosen.`);
    const poLine = order.items.id(item.poLineId);
    if (!poLine) throw httpError(422, 'ORDER_LINE_NOT_FOUND', `Line ${index + 1} is not on ${order.number}.`);
    return { item, poLine, index };
  });
  const products = await purchase.productsFor(req, resolved.map(({ item, poLine }) => item.productId || poLine?.productId), session);
  const id = new mongoose.Types.ObjectId();
  const lines = [];
  const stock = [];
  for (const { item, poLine, index } of resolved) {
    const productId = item.productId || poLine?.productId;
    const product = productId ? products.get(String(productId)) : null;
    if (!product) throw httpError(422, 'PRODUCT_REQUIRED', `Line ${index + 1}: choose a product — only products come into stock.`, [{ field: `items.${index}.productId`, message: 'required' }]);
    if (poLine && String(poLine.productId) !== String(product._id)) throw httpError(422, 'ORDER_LINE_PRODUCT', `Line ${index + 1} is ${poLine.name} on ${order.number}.`);
    const unit = poLine ? poLine.unit || product.unit : String(item.unit || product.unit || '');
    const factor = purchase.factorOf(product, unit);
    if (!factor) throw httpError(422, 'UNKNOWN_UNIT', `${product.name} has no unit "${unit}".`);
    const quantity = q3(item.quantity);
    if (quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', `Line ${index + 1}: enter a quantity above zero.`, [{ field: `items.${index}.quantity`, message: 'required' }]);
    if (poLine) {
      const left = Math.max(q3(poLine.quantity - (poLine.receivedQty || 0)), 0);
      if (quantity > left + EPSILON) {
        throw httpError(422, 'MORE_THAN_ORDERED', `Line ${index + 1}: only ${left} ${unit} of ${product.name} are still to come on ${order.number}. Receive the extra without the order.`, [{ field: `items.${index}.quantity`, message: String(left) }]);
      }
    }
    // The rate before GST: the order's (after its discount), else the one given, else the usual buying rate.
    const rate = poLine && poLine.quantity > 0 && !(item.unitPricePaise >= 0)
      ? poLine.taxablePaise / poLine.quantity
      : item.unitPricePaise ?? (product.purchasePricePaise || 0) * factor;
    lines.push({
      productId: product._id, name: product.name, hsnSac: product.hsnSac || '', unit, quantity, unitPricePaise: Math.round(rate), discountType: 'percent', discountValue: 0,
      gstRatePct: poLine ? poLine.gstRatePct : item.gstRatePct ?? product.gstRatePct ?? 0, ...(poLine && { poLineId: poLine._id }),
      ...(item.batchNo && { batchNo: String(item.batchNo).trim() }), ...(item.expiry && { expiry: new Date(item.expiry) }), ...(item.serials?.length && { serials: item.serials }),
    });
    stock.push({
      productId: product._id, godownId: godown._id, quantity: q3(quantity * factor), kind: 'receipt', unitCostPaise: rate / factor,
      batchNo: item.batchNo, expiry: item.expiry, serials: item.serials, ...(factor !== 1 && { entered: { quantity, unit } }),
    });
    if (poLine) poLine.receivedQty = q3((poLine.receivedQty || 0) + quantity);
  }
  const supply = purchase.supplyOf(organization, supplier);
  const priced = priceDocument(lines, supply, { roundOff: false });
  const { number, financialYear } = await purchase.numberFor(organizationId, 'grn', at, session);
  const [receipt] = await GoodsReceipt.create([{
    _id: id, organizationId, number, financialYear, supplierId: supplier._id, supplier: purchase.snapshotOf(supplier),
    purchaseOrderId: order?._id, purchaseOrderNumber: order?.number || '', godownId: godown._id, receivedAt: at, supplierChallan,
    items: priced.items, valuePaise: priced.totals.taxablePaise, notes, status: 'received', billId, madeByBill, ...purchase.creator(req),
  }], { session });
  const moves = await inventory.post(organizationId, stock, { session, by: purchase.by(req), ref: { kind: 'purchase', id, number }, group: id, at, note: `${number} · ${supplier.name}` });
  if (order) {
    order.status = receivingStatus(order);
    await order.save({ session });
  }
  // The usual buying rate becomes the latest one (per the product's own unit).
  for (const line of stock) await Product.updateOne({ _id: line.productId }, { $set: { purchasePricePaise: Math.round(line.unitCostPaise) } }, { session });
  return { receipt, moves };
}

// The receipt undone, in the caller's transaction: its stock goes back out, the order's lines open again.
async function cancelReceiptIn(req, receipt, session, note = 'Goods receipt cancelled') {
  const organizationId = orgOf(req);
  const moves = await StockMove.find({ organizationId, 'ref.kind': 'purchase', 'ref.id': receipt._id, kind: 'receipt', reversedBy: null }).session(session);
  try {
    await inventory.reverse(organizationId, moves, { by: purchase.by(req), ref: { kind: 'purchase', id: receipt._id, number: receipt.number }, group: new mongoose.Types.ObjectId(), note }, session);
  } catch (error) {
    if (['NOT_ENOUGH_STOCK', 'SERIAL_NOT_HERE'].includes(error.code)) {
      throw httpError(409, 'STOCK_GONE', `Some of these goods have gone out of stock already (${error.message}). Return them to the supplier with a debit note instead.`);
    }
    throw error;
  }
  if (receipt.purchaseOrderId) {
    const order = await PurchaseOrder.findOne({ _id: receipt.purchaseOrderId, organizationId }).session(session);
    if (order) {
      for (const line of receipt.items) {
        const poLine = line.poLineId && order.items.id(line.poLineId);
        if (poLine) poLine.receivedQty = Math.max(q3((poLine.receivedQty || 0) - line.quantity), 0);
      }
      order.status = receivingStatus(order);
      await order.save({ session });
    }
  }
  receipt.status = 'cancelled';
  receipt.cancelledAt = new Date();
  await receipt.save({ session });
  return moves.map((m) => m.productId);
}

// POST /erp/goods-receipts — against an order (purchaseOrderId) or without one (supplierId).
async function createReceipt(req, body) {
  await inventory.ensureInventory(orgOf(req));
  const at = purchase.stockMoment(body.receivedOn);
  const result = await purchase.transaction(async (session) => {
    const order = body.purchaseOrderId ? await orderOf(req, body.purchaseOrderId, session) : null;
    if (order && !OPEN.includes(order.status)) throw httpError(409, 'ORDER_NOT_OPEN', `${order.number} is ${order.status.replace('_', ' ')}: nothing more comes against it.`);
    if (order && body.supplierId && String(body.supplierId) !== String(order.supplierId)) throw httpError(422, 'SUPPLIER_MISMATCH', `${order.number} is for ${order.supplier?.name}.`);
    const supplier = await purchase.supplierOf(req, order ? order.supplierId : body.supplierId, { active: !order, session });
    const godown = await purchase.godownOf(req, body.godownId || order?.godownId, session);
    return receiveIn(req, { supplier, order, godown, at, supplierChallan: body.supplierChallan || '', items: body.items, notes: body.notes || '' }, session);
  });
  await inventory.checkLowStock(orgOf(req), result.moves.map((m) => m.productId));
  await audit(req, { action: 'goods_receipt.created', entityType: 'GoodsReceipt', entityId: result.receipt._id, changes: { number: result.receipt.number, lines: result.moves.length } });
  return serializeReceipt(result.receipt);
}

// POST /erp/goods-receipts/:id/cancel — not once it is on a bill (cancel the bill first).
async function cancelReceipt(req, id, { reason = '' } = {}) {
  const receipt = await purchase.transaction(async (session) => {
    const found = mongoose.isValidObjectId(id) ? await GoodsReceipt.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
    if (!found) throw httpError(404, 'NOT_FOUND', 'Goods receipt not found');
    if (found.status === 'cancelled') throw httpError(409, 'ALREADY_CANCELLED', `${found.number} is cancelled already.`);
    if (found.billId) {
      const bill = await PurchaseBill.findOne({ _id: found.billId, status: { $ne: 'cancelled' } }).select('number').session(session).lean();
      if (bill) throw httpError(409, 'RECEIPT_BILLED', `${found.number} is on bill ${bill.number}: cancel the bill first.`);
    }
    found.cancelReason = reason;
    await cancelReceiptIn(req, found, session);
    return found;
  });
  await inventory.checkLowStock(orgOf(req), receipt.items.map((line) => line.productId));
  await audit(req, { action: 'goods_receipt.cancelled', entityType: 'GoodsReceipt', entityId: receipt._id, changes: { number: receipt.number, reason } });
  return serializeReceipt(receipt);
}

// GET /erp/goods-receipts — q: number, supplier or challan; unbilled: not on a bill yet.
async function listReceipts(req, { q = '', supplierId, purchaseOrderId, status, unbilled, from, to, page = 1, limit = 50 } = {}) {
  const filter = { organizationId: orgOf(req), ...purchase.rangeOf('receivedAt', from, to) };
  if (supplierId) filter.supplierId = supplierId;
  if (purchaseOrderId) filter.purchaseOrderId = purchaseOrderId;
  if (status) filter.status = status;
  if (unbilled) Object.assign(filter, { status: 'received', billId: null });
  if (q) {
    const pattern = new RegExp(purchase.escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { 'supplier.name': pattern }, { supplierChallan: pattern }, { purchaseOrderNumber: pattern }];
  }
  const [items, total, godowns] = await Promise.all([
    GoodsReceipt.find(filter).sort({ receivedAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    GoodsReceipt.countDocuments(filter),
    Godown.find({ organizationId: orgOf(req) }).select('name').lean(),
  ]);
  const names = new Map(godowns.map((g) => [String(g._id), g.name]));
  return {
    items: items.map((r) => serializeReceipt(r, { godownName: names.get(String(r.godownId)) || '' })),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
  };
}

// GET /erp/goods-receipts/:id
async function getReceipt(req, id) {
  const receipt = mongoose.isValidObjectId(id) ? await GoodsReceipt.findOne({ _id: id, organizationId: orgOf(req) }).lean() : null;
  if (!receipt) throw httpError(404, 'NOT_FOUND', 'Goods receipt not found');
  const [godown, bill] = await Promise.all([
    Godown.findById(receipt.godownId).select('name').lean(),
    receipt.billId ? PurchaseBill.findById(receipt.billId).select('number status').lean() : null,
  ]);
  return serializeReceipt(receipt, { godownName: godown?.name || '', bill: bill ? { id: bill._id, number: bill.number, status: bill.status } : null });
}

module.exports = {
  OPEN, shareUrlOf, receivingStatus, serializeOrder, orderOf, createOrder, updateOrder, sendOrder, cancelOrder, listOrders, getOrder, pdf, pdfFor, sharedPdf,
  serializeReceipt, receiveIn, cancelReceiptIn, createReceipt, cancelReceipt, listReceipts, getReceipt,
};
