const mongoose = require('mongoose');
const Order = require('../models/Order');
const TaxInvoice = require('../models/TaxInvoice');
const DeliveryChallan = require('../models/DeliveryChallan');
const SalesReturn = require('../models/SalesReturn');
const StockMove = require('../models/StockMove');
const Product = require('../models/Product');
const Contact = require('../models/Contact');
const Godown = require('../models/Godown');
const Organization = require('../models/Organization');
const PriceList = require('../models/PriceList');
const inventory = require('./inventoryService');
const priceLists = require('./priceListService');
const purchase = require('./purchaseService');
const orders = require('./orderService');
const invoices = require('./invoiceService');
const { sellerOf } = require('./quotationService');
const { sellerStateCode, billingOf } = require('./organizationService');
const { renderDocumentPdf, day: pdfDay } = require('./quotationPdf');
const { supplyFor, priceDocument } = require('../utils/gst');
const { stateCodeFor, stateName } = require('../constants/gst');
const { normalizeGstin, stateCodeFromGstin } = require('../utils/gstin');
const { normalizePhone } = require('../utils/phone');
const { nextSequence } = require('../utils/counter');
const { financialYear } = require('../utils/money');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Sales (Phase 1D of docs/SUITE_10_PHASES_PLAN.md; D159; docs/ERP.md section 6). The
// CRM's quotation → order → tax invoice stays as it is; ERP adds:
// - the counter bill: a sale over the counter in one go — an order (source counter) delivered at
//   once, its stock out of a godown, its tax invoice and the payment (the change to give back);
// - delivery challans: goods out without an invoice (sent ahead, on approval, job work, other);
//   what comes back goes into stock again, what the customer keeps becomes an order with its invoice;
// - sales returns: the credit note against the invoice, with the goods back into a godown at the
//   cost they left at (in the same batches and pieces);
// - price lists (services/priceListService.js) for the rates.
// Over the counter the place of supply is the company's own state (the goods are delivered there).

const { EPSILON, q3, orgOf, by } = purchase;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const plain = (doc) => (doc?.toObject ? doc.toObject() : doc);
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WALK_IN = 'Walk-in customer';

const supplyParts = (supply) => ({
  sellerStateCode: supply.sellerStateCode, placeOfSupplyCode: supply.placeOfSupplyCode, interState: supply.interState,
  zeroRated: supply.zeroRated, taxLabel: supply.taxLabel, stateAssumed: supply.stateAssumed,
});

// --- what the sales pages need -----------------------------------------------------------------------

// GET /erp/sales/context — godowns, price lists, the company's GST state and whether it can bill.
async function context(req) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const [organization, godowns, lists] = await Promise.all([
    Organization.findById(organizationId).lean(),
    Godown.find({ organizationId, active: true }).sort({ isDefault: -1, name: 1 }).select('name isDefault').lean(),
    PriceList.find({ organizationId, active: true }).sort({ isDefault: -1, name: 1 }).select('name discountPct isDefault').lean(),
  ]);
  const code = sellerStateCode(organization) || '';
  const seller = sellerOf(organization);
  return {
    godowns: godowns.map((g) => ({ id: g._id, name: g.name, isDefault: Boolean(g.isDefault) })),
    priceLists: lists.map((l) => ({ id: l._id, name: l.name, discountPct: l.discountPct || 0, isDefault: Boolean(l.isDefault) })),
    company: {
      name: organization?.name || '', stateCode: code, state: stateName(code), gstin: organization?.gstin || '', address: seller.address || '', city: seller.city || '',
      phone: seller.phone || '', canInvoice: Boolean(seller.gstin && seller.address),
    },
    roundOff: billingOf(organization).roundOff,
  };
}

// GET /erp/sales/products — q, code (scanned) or ids; with the stock there is and the rate on a list.
async function products(req, { q = '', code = '', ids, priceListId, limit = 10 } = {}) {
  const filter = { organizationId: orgOf(req), deletedAt: null, active: { $ne: false } };
  if (ids) filter._id = { $in: ids.split(',') };
  else if (code) filter.$or = [{ barcode: code }, { sku: code }];
  else if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: pattern }, { sku: pattern }, { barcode: q }];
  }
  const [items, list] = await Promise.all([
    Product.find(filter).sort({ name: 1 }).limit(ids ? 100 : code ? 1 : limit).select('name sku barcode unit units tracking hsnSac gstRatePct pricePaise stockQty').lean(),
    priceListId ? priceLists.listOf(req, priceListId) : null,
  ]);
  return items.map((p) => ({
    id: p._id, name: p.name, sku: p.sku || '', barcode: p.barcode || '', unit: p.unit || '', units: p.units || [], tracking: p.tracking || 'none',
    hsnSac: p.hsnSac || '', gstRatePct: p.gstRatePct || 0, pricePaise: p.pricePaise || 0, ratePaise: priceLists.rateFor(list, p),
    quantity: typeof p.stockQty === 'number' ? p.stockQty : null,
  }));
}

// GET /erp/sales/customers?q — the company's contacts, with their price list.
async function customers(req, { q = '', limit = 10 } = {}) {
  const filter = { organizationId: orgOf(req), deletedAt: null };
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    const digits = q.replace(/\D/g, '');
    filter.$or = [{ name: pattern }, { company: pattern }, { gstin: pattern }, { city: pattern }, ...(digits.length >= 4 ? [{ phone: new RegExp(digits) }, { phoneE164: new RegExp(digits) }] : [])];
  }
  const found = await Contact.find(filter).sort({ updatedAt: -1 }).limit(limit).select('name company phone phoneE164 gstin stateCode state city address priceListId').lean();
  const lists = new Map((await PriceList.find({ organizationId: orgOf(req), _id: { $in: found.map((c) => c.priceListId).filter(Boolean) } }).select('name').lean()).map((l) => [String(l._id), l.name]));
  return found.map((c) => ({
    id: c._id, name: c.name, company: c.company || '', phone: c.phone || c.phoneE164 || '', gstin: c.gstin || '', city: c.city || '',
    stateCode: stateCodeFromGstin(c.gstin) || c.stateCode || stateCodeFor(c.state) || '', priceListId: c.priceListId || null, priceListName: lists.get(String(c.priceListId)) || '',
  }));
}

// --- the customer and the lines ---------------------------------------------------------------------------

// The customer on a document: a CRM contact (chosen, or found by the phone typed), with what was
// typed over it; the GSTIN decides the state.
async function partyFor(req, { contactId, ...typed } = {}) {
  let contact = null;
  if (contactId) {
    contact = mongoose.isValidObjectId(contactId) ? await Contact.findOne({ _id: contactId, organizationId: orgOf(req), deletedAt: null }).lean() : null;
    if (!contact) throw httpError(404, 'NOT_FOUND', 'Customer not found');
  } else if (typed.phone) {
    const e164 = normalizePhone(typed.phone);
    if (e164) contact = await Contact.findOne({ organizationId: orgOf(req), deletedAt: null, $or: [{ phoneE164: e164 }, { phone: e164 }] }).lean();
  }
  const party = {
    name: contact?.name || '', company: contact?.company || '', phone: contact?.phone || contact?.phoneE164 || '', email: contact?.email || '',
    gstin: contact?.gstin || '', address: contact?.address || '', city: contact?.city || '', state: contact?.state || '', stateCode: contact?.stateCode || '', postalCode: '',
  };
  for (const key of ['name', 'company', 'phone', 'gstin', 'address', 'city', 'state', 'stateCode', 'postalCode']) {
    if (typeof typed[key] === 'string' && typed[key].trim()) party[key] = typed[key].trim();
  }
  party.gstin = normalizeGstin(party.gstin);
  party.stateCode = stateCodeFromGstin(party.gstin) || stateCodeFor(party.stateCode) || stateCodeFor(party.state) || '';
  party.state = stateName(party.stateCode) || party.state;
  if (party.phone && !party.phone.includes('•')) party.phone = normalizePhone(party.phone) || party.phone;
  return { contact, party };
}

const factorOf = (product, unit) => (!unit || unit === product.unit ? 1 : (product.units || []).find((u) => u.name === unit)?.factor || null);

// The lines of a sale or a challan, priced: the rate typed, else the list's (or the selling price)
// for the unit chosen. inclusive: the rates typed include GST (a shop's MRP), taken out here.
async function linesFor(req, items, { list, inclusive = false, goodsOnly = false } = {}) {
  const products = await purchase.productsFor(req, items.map((i) => i.productId));
  return items.map((item, index) => {
    const product = item.productId ? products.get(String(item.productId)) : null;
    if (item.productId && !product) throw httpError(404, 'NOT_FOUND', `Line ${index + 1}: product not found.`);
    if (goodsOnly && !product) throw httpError(422, 'PRODUCT_REQUIRED', `Line ${index + 1}: choose a product.`, [{ field: `items.${index}.productId`, message: 'required' }]);
    const name = String(item.name || product?.name || '').trim();
    if (!name) throw httpError(422, 'LINE_NAME_REQUIRED', `Line ${index + 1}: enter what it is.`, [{ field: `items.${index}.name`, message: 'required' }]);
    const unit = product ? String(item.unit || product.unit || '') : String(item.unit || '').trim();
    const factor = product ? factorOf(product, unit) : 1;
    if (!factor) throw httpError(422, 'UNKNOWN_UNIT', `${product.name} has no unit "${unit}".`);
    const quantity = q3(item.quantity);
    if (quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', `Line ${index + 1}: enter a quantity above zero.`, [{ field: `items.${index}.quantity`, message: 'required' }]);
    const gstRatePct = item.gstRatePct ?? product?.gstRatePct ?? 0;
    let rate = item.unitPricePaise ?? (product ? Math.round(priceLists.rateFor(list, product) * factor) : 0);
    if (inclusive && item.unitPricePaise != null) rate = Math.round((item.unitPricePaise * 100) / (100 + gstRatePct));
    return {
      ...(product && { productId: product._id }), name, description: '', hsnSac: String(product?.hsnSac || item.hsnSac || ''), unit, quantity,
      unitPricePaise: rate, discountType: 'percent', discountValue: item.discountPct || 0, gstRatePct,
      factor, product, batchNo: item.batchNo, serials: item.serials,
    };
  });
}

// A new order's number (as the CRM's: the prefix of Settings → Billing, the financial year).
async function orderNumber(organization, session) {
  const year = financialYear();
  const seq = await nextSequence(organization._id, `order:${year}`, { session });
  return { number: `${billingOf(organization).prefixes.order}/${year}/${String(seq).padStart(4, '0')}`, financialYear: year };
}

const orderItems = (priced) => priced.items.map(({ factor, product, batchNo, serials, ...line }) => line);

// After an order is made: its tax invoice; failing that (no GSTIN yet …) the order stands and the
// reason comes back to show, as when an order is dispatched (D101).
async function invoiceFor(req, orderId) {
  try {
    return { invoice: (await invoices.createForOrder(req, orderId)).invoice };
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) throw error;
    return { invoiceError: error.message };
  }
}

// --- the counter bill ---------------------------------------------------------------------------------------

// POST /erp/counter — { customer?, godownId?, priceListId?, inclusive?, items, payment? }: the sale in
// one go. The stock must be there (never sold below zero). payment.amountPaise: what was handed
// over — more than the bill gives change, less leaves the rest due.
async function counterSale(req, body) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const organization = await Organization.findById(organizationId);
  const seller = invoices.sellerReady(organization); // a counter bill is a tax invoice
  const godown = await purchase.godownOf(req, body.godownId);
  const { contact, party } = await partyFor(req, body.customer || {});
  if (!party.name) party.name = party.company || WALK_IN;
  const list = body.priceListId
    ? await priceLists.listOf(req, body.priceListId)
    : (await priceLists.forCustomer(organizationId, { contactId: contact?._id })) || (await priceLists.defaultList(organizationId));
  const lines = await linesFor(req, body.items, { list, inclusive: Boolean(body.inclusive) });
  const ours = sellerStateCode(organization);
  const supply = supplyFor({ sellerStateCode: ours, placeOfSupplyCode: ours, buyerGstin: party.gstin });
  const priced = priceDocument(lines, supply, { roundOff: billingOf(organization).roundOff });
  if (priced.totals.grandTotalPaise <= 0) throw httpError(422, 'BILL_EMPTY', 'The bill comes to nothing: check its lines.');
  const now = new Date();
  let order;
  let moves = [];
  await mongoose.connection.transaction(async (session) => {
    const id = new mongoose.Types.ObjectId();
    const { number, financialYear: year } = await orderNumber(organization, session);
    const stock = priced.items.map((line, index) => ({ line, source: lines[index] })).filter(({ source }) => source.product && typeof source.product.stockQty === 'number');
    moves = await inventory.post(organizationId, stock.map(({ line, source }) => ({
      productId: source.product._id, godownId: godown._id, quantity: -q3(line.quantity * source.factor), kind: 'sale',
      batchNo: source.batchNo, serials: source.serials, ...(source.factor !== 1 && { entered: { quantity: line.quantity, unit: line.unit } }),
    })), { session, by: by(req), ref: { kind: 'order', id, number }, group: id, at: now, note: `${number} · counter` });
    const taken = new Map();
    for (const move of moves) taken.set(String(move.productId), q3((taken.get(String(move.productId)) || 0) - move.quantity));
    order = new Order({
      _id: id, organizationId, number, financialYear: year, source: 'counter', contactId: contact?._id, ownerId: req.member?._id,
      stage: 'Delivered', orderDate: now, billTo: party, seller, supply: supplyParts(supply), items: orderItems(priced), totals: priced.totals,
      dispatch: { dispatchedAt: now }, deliveredAt: now, stockReduced: true,
      stockMoves: [...taken].map(([productId, quantity]) => ({ productId, quantity, ledger: true })),
      history: [{ stage: 'Delivered', from: '', at: now, byUserId: req.user._id, byName: req.user.name || '', note: 'Counter bill' }],
      createdById: req.user._id,
    });
    await order.save({ session });
  });
  if (moves.length) await inventory.checkLowStock(organizationId, moves.map((m) => m.productId));
  const result = await invoiceFor(req, order._id);
  const fresh = await Order.findById(order._id);
  const owed = orders.owedPaise(fresh);
  const handed = Math.max(Math.round(body.payment?.amountPaise || 0), 0);
  let receiptPaise = 0;
  if (handed > 0) {
    receiptPaise = Math.min(handed, owed);
    await orders.recordPayment(req, order._id, { source: 'manual', amountPaise: receiptPaise, method: body.payment?.method || 'cash', reference: String(body.payment?.reference || '').trim(), paidAt: now });
  }
  await audit(req, { action: 'counter.sale', entityType: 'Order', entityId: order._id, changes: { number: order.number, totalPaise: priced.totals.grandTotalPaise, paidPaise: receiptPaise } });
  const done = await Order.findById(order._id);
  return {
    order: orders.serializeOrder(done), ...result, priceList: list ? { id: list._id, name: list.name } : null,
    paidPaise: receiptPaise, changePaise: Math.max(handed - owed, 0), duePaise: orders.duePaise(done),
  };
}

// GET /erp/counter — the counter's latest bills (today first).
async function counterSales(req, { page = 1, limit = 20 } = {}) {
  const filter = { organizationId: orgOf(req), source: 'counter' };
  const [items, total] = await Promise.all([
    Order.find(filter).sort({ orderDate: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  const bills = await TaxInvoice.find({ organizationId: orgOf(req), orderId: { $in: items.map((o) => o._id) }, kind: 'invoice' }).select('orderId number status').lean();
  const billOf = new Map(bills.map((b) => [String(b.orderId), b]));
  return {
    items: items.map((o) => ({
      id: o._id, number: o.number, at: o.orderDate, customer: o.billTo?.name || '', totalPaise: o.totals?.grandTotalPaise || 0, paidPaise: o.amountPaidPaise || 0,
      duePaise: orders.duePaise(o), stage: o.stage, invoice: billOf.get(String(o._id)) ? { id: billOf.get(String(o._id))._id, number: billOf.get(String(o._id)).number } : null,
    })),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
  };
}

// --- delivery challans --------------------------------------------------------------------------------------

function challanStatus(challan) {
  if (['cancelled', 'invoiced'].includes(challan.status)) return challan.status;
  const out = challan.items.reduce((sum, l) => sum + l.quantity, 0);
  const back = challan.items.reduce((sum, l) => sum + (l.returnedQty || 0), 0);
  if (back + EPSILON >= out) return 'returned';
  return back > EPSILON ? 'partly_returned' : 'open';
}

function serializeChallan(c, extra = {}) {
  const x = plain(c);
  return {
    id: x._id, number: x.number, financialYear: x.financialYear, challanDate: x.challanDate, purpose: x.purpose, contactId: x.contactId || null,
    party: x.party || {}, godownId: x.godownId, valuePaise: x.valuePaise || 0, transport: x.transport || {}, notes: x.notes || '', status: x.status,
    items: (x.items || []).map((l) => ({
      id: l._id, productId: l.productId, name: l.name, hsnSac: l.hsnSac || '', unit: l.unit || '', quantity: l.quantity, unitPricePaise: l.unitPricePaise,
      gstRatePct: l.gstRatePct, taxablePaise: l.taxablePaise, returnedQty: l.returnedQty || 0, invoicedQty: l.invoicedQty || 0,
      outQty: Math.max(q3(l.quantity - (l.returnedQty || 0) - (l.invoicedQty || 0)), 0),
    })),
    orderId: x.orderId || null, orderNumber: x.orderNumber || '', cancelledAt: x.cancelledAt || null, cancelReason: x.cancelReason || '',
    createdByName: x.createdByName || '', createdAt: x.createdAt,
    ...extra,
  };
}

async function challanOf(req, id, session = null) {
  const challan = mongoose.isValidObjectId(id) ? await DeliveryChallan.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!challan) throw httpError(404, 'NOT_FOUND', 'Delivery challan not found');
  return challan;
}

// POST /erp/challans — goods out of a godown, at their value on the customer's list.
async function createChallan(req, body) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const godown = await purchase.godownOf(req, body.godownId);
  const { contact, party } = await partyFor(req, { contactId: body.contactId, ...(body.party || {}) });
  if (!party.name) throw httpError(422, 'PARTY_REQUIRED', 'Choose the customer, or type who the goods go to.', [{ field: 'party.name', message: 'required' }]);
  const list = await priceLists.forCustomer(organizationId, { contactId: contact?._id });
  const lines = await linesFor(req, body.items, { list, goodsOnly: true });
  const date = purchase.documentDate(body.challanDate, 'challanDate');
  const organization = await Organization.findById(organizationId);
  const supply = supplyFor({ sellerStateCode: sellerStateCode(organization), buyerGstin: party.gstin, buyerStateCode: party.stateCode });
  const priced = priceDocument(lines, supply, { roundOff: false });
  const at = purchase.stockMoment(body.challanDate);
  let challan;
  let moves = [];
  await mongoose.connection.transaction(async (session) => {
    const id = new mongoose.Types.ObjectId();
    const { number, financialYear: year } = await purchase.numberFor(organizationId, 'challan', date, session);
    moves = await inventory.post(organizationId, lines.map((line) => ({
      productId: line.productId, godownId: godown._id, quantity: -q3(line.quantity * line.factor), kind: 'challan_out',
      batchNo: line.batchNo, serials: line.serials, ...(line.factor !== 1 && { entered: { quantity: line.quantity, unit: line.unit } }),
    })), { session, by: by(req), ref: { kind: 'challan', id, number }, group: id, at, note: `${number} · ${party.name}` });
    [challan] = await DeliveryChallan.create([{
      _id: id, organizationId, number, financialYear: year, challanDate: date, purpose: body.purpose || 'supply', contactId: contact?._id, party,
      godownId: godown._id, valuePaise: priced.totals.taxablePaise, transport: body.transport || {}, notes: body.notes || '', status: 'open',
      items: priced.items.map((line, index) => ({
        productId: line.productId, name: line.name, hsnSac: line.hsnSac, unit: line.unit, factor: lines[index].factor, quantity: line.quantity,
        unitPricePaise: line.unitPricePaise, gstRatePct: line.gstRatePct, taxablePaise: line.taxablePaise,
      })),
      createdById: req.user?._id, createdByName: req.user?.name || '',
    }], { session });
  });
  await inventory.checkLowStock(organizationId, moves.map((m) => m.productId));
  await audit(req, { action: 'challan.created', entityType: 'DeliveryChallan', entityId: challan._id, changes: { number: challan.number, purpose: challan.purpose, lines: challan.items.length } });
  return serializeChallan(challan, { warnings: supply.warnings.filter((w) => w.code !== 'SELLER_STATE_UNKNOWN') });
}

// POST /erp/challans/:id/return — goods that came back: into stock again (the same batches and pieces).
async function returnChallan(req, id, { items, date, note = '' }) {
  const organizationId = orgOf(req);
  const at = purchase.stockMoment(date);
  let challan;
  let made = [];
  await mongoose.connection.transaction(async (session) => {
    made = [];
    challan = await challanOf(req, id, session);
    if (!['open', 'partly_returned'].includes(challan.status)) throw httpError(409, 'CHALLAN_CLOSED', `${challan.number} is ${challan.status.replace('_', ' ')}: nothing more comes back on it.`);
    for (const [index, item] of items.entries()) {
      const line = challan.items.id(item.lineId);
      if (!line) throw httpError(422, 'LINE_NOT_FOUND', `Line ${index + 1} is not on ${challan.number}.`);
      const quantity = q3(item.quantity);
      const out = q3(line.quantity - (line.returnedQty || 0) - (line.invoicedQty || 0));
      if (quantity <= EPSILON) continue;
      if (quantity > out + EPSILON) throw httpError(422, 'MORE_THAN_OUT', `Only ${out} ${line.unit} of ${line.name} are still out on ${challan.number}.`, [{ field: `items.${index}.quantity`, message: String(out) }]);
      const outMoves = await StockMove.find({ organizationId, 'ref.kind': 'challan', 'ref.id': challan._id, productId: line.productId, kind: 'challan_out' }).session(session);
      made.push(...await inventory.bringBack(organizationId, outMoves, q3(quantity * (line.factor || 1)), {
        by: by(req), ref: { kind: 'challan', id: challan._id, number: challan.number }, group: challan._id, at, note: note || `${challan.number}: back`,
      }, { kind: 'challan_in', serials: item.serials }, session));
      line.returnedQty = q3((line.returnedQty || 0) + quantity);
    }
    if (!made.length) throw httpError(422, 'NOTHING_BACK', 'Enter what came back on at least one line.');
    challan.status = challanStatus(challan);
    await challan.save({ session });
  });
  await inventory.checkLowStock(organizationId, made.map((m) => m.productId));
  await audit(req, { action: 'challan.returned', entityType: 'DeliveryChallan', entityId: challan._id, changes: { number: challan.number, lines: made.length } });
  return serializeChallan(challan);
}

// POST /erp/challans/:id/invoice — what the customer kept (sent ahead, or on approval) becomes an
// order (delivered; its goods left on the challan) with its tax invoice; the challan is closed.
async function invoiceChallan(req, id, { billTo } = {}) {
  const organizationId = orgOf(req);
  const organization = await Organization.findById(organizationId);
  const seller = invoices.sellerReady(organization);
  const found = await challanOf(req, id);
  if (!['supply', 'approval'].includes(found.purpose)) throw httpError(409, 'NOT_FOR_SALE', 'Goods on job work (or sent for another reason) come back; they are not invoiced.');
  let order;
  await mongoose.connection.transaction(async (session) => {
    const challan = await challanOf(req, id, session);
    if (!['open', 'partly_returned'].includes(challan.status)) throw httpError(409, 'CHALLAN_CLOSED', `${challan.number} is ${challan.status.replace('_', ' ')}.`);
    const kept = challan.items.map((line) => ({ line, quantity: q3(line.quantity - (line.returnedQty || 0) - (line.invoicedQty || 0)) })).filter((k) => k.quantity > EPSILON);
    if (!kept.length) throw httpError(409, 'NOTHING_KEPT', `Everything on ${challan.number} came back: there is nothing to invoice.`);
    const party = { ...plain(challan.party), ...(billTo || {}) };
    party.gstin = normalizeGstin(party.gstin);
    party.stateCode = stateCodeFromGstin(party.gstin) || stateCodeFor(party.stateCode) || '';
    const supply = supplyFor({ sellerStateCode: sellerStateCode(organization), buyerGstin: party.gstin, buyerStateCode: party.stateCode });
    const priced = priceDocument(kept.map(({ line, quantity }) => ({
      productId: line.productId, name: line.name, description: '', hsnSac: line.hsnSac, unit: line.unit, quantity, unitPricePaise: line.unitPricePaise,
      discountType: 'amount', discountValue: 0, gstRatePct: line.gstRatePct,
    })), supply, { roundOff: billingOf(organization).roundOff });
    const { number, financialYear: year } = await orderNumber(organization, session);
    const now = new Date();
    [order] = await Order.create([{
      organizationId, number, financialYear: year, source: 'challan', challanId: challan._id, challanNumber: challan.number, contactId: challan.contactId,
      ownerId: req.member?._id, stage: 'Delivered', orderDate: now, billTo: party, seller, supply: supplyParts(supply), items: priced.items, totals: priced.totals,
      dispatch: { transporter: challan.transport?.transporter || '', lrNumber: challan.transport?.lrNumber || '', vehicleNumber: challan.transport?.vehicleNumber || '', dispatchedAt: challan.challanDate },
      deliveredAt: now, stockReduced: true, stockMoves: [],
      history: [{ stage: 'Delivered', from: '', at: now, byUserId: req.user._id, byName: req.user.name || '', note: `From delivery challan ${challan.number}` }],
      createdById: req.user._id,
    }], { session });
    // What the kept goods cost (at the cost they went out at), for the books (D160).
    let cost = 0;
    for (const { line, quantity } of kept) {
      const outs = await StockMove.find({ organizationId, 'ref.kind': 'challan', 'ref.id': challan._id, productId: line.productId, kind: 'challan_out' }).session(session).lean();
      const outQty = outs.reduce((sum, m) => sum - m.quantity, 0);
      const outValue = outs.reduce((sum, m) => sum - m.valuePaise, 0);
      if (outQty > EPSILON) cost += Math.round((outValue / outQty) * quantity * (line.factor || 1));
    }
    challan.invoicedAt = now;
    challan.invoicedCostPaise = cost;
    for (const { line, quantity } of kept) line.invoicedQty = q3((line.invoicedQty || 0) + quantity);
    challan.status = 'invoiced';
    challan.orderId = order._id;
    challan.orderNumber = order.number;
    await challan.save({ session });
  });
  const result = await invoiceFor(req, order._id);
  await audit(req, { action: 'challan.invoiced', entityType: 'DeliveryChallan', entityId: found._id, changes: { number: found.number, order: order.number } });
  return { challan: serializeChallan(await DeliveryChallan.findById(found._id)), order: orders.serializeOrder(await Order.findById(order._id)), ...result };
}

// The order made from a challan was cancelled: its goods are still out on the challan (orderService).
async function reopenChallan(order, session) {
  const challan = await DeliveryChallan.findOne({ _id: order.challanId, organizationId: order.organizationId }).session(session);
  if (!challan || String(challan.orderId) !== String(order._id)) return;
  for (const line of challan.items) line.invoicedQty = 0;
  challan.invoicedAt = undefined;
  challan.invoicedCostPaise = 0;
  challan.orderId = undefined;
  challan.orderNumber = '';
  challan.status = 'open';
  challan.status = challanStatus(challan);
  await challan.save({ session });
}

// POST /erp/challans/:id/cancel — made by mistake, nothing back or invoiced yet: its goods are back in stock.
async function cancelChallan(req, id, { reason = '' } = {}) {
  const organizationId = orgOf(req);
  let challan;
  let made = [];
  await mongoose.connection.transaction(async (session) => {
    challan = await challanOf(req, id, session);
    if (challan.status !== 'open' || challan.items.some((l) => (l.returnedQty || 0) > 0 || (l.invoicedQty || 0) > 0)) {
      throw httpError(409, 'CHALLAN_IN_USE', `Goods on ${challan.number} came back or were invoiced already: bring the rest back instead.`);
    }
    const moves = await StockMove.find({ organizationId, 'ref.kind': 'challan', 'ref.id': challan._id, kind: 'challan_out', reversedBy: null }).session(session);
    made = await inventory.reverse(organizationId, moves, { by: by(req), ref: { kind: 'challan', id: challan._id, number: challan.number }, group: new mongoose.Types.ObjectId(), note: 'Challan cancelled' }, session);
    challan.status = 'cancelled';
    challan.cancelledAt = new Date();
    challan.cancelReason = reason;
    await challan.save({ session });
  });
  await inventory.checkLowStock(organizationId, made.map((m) => m.productId));
  await audit(req, { action: 'challan.cancelled', entityType: 'DeliveryChallan', entityId: challan._id, changes: { number: challan.number, reason } });
  return serializeChallan(challan);
}

// GET /erp/challans — q: number or customer; status: one, or out (open and part back).
async function listChallans(req, { q = '', status, purpose, from, to, page = 1, limit = 50 } = {}) {
  const filter = { organizationId: orgOf(req), ...purchase.rangeOf('challanDate', from, to) };
  if (status === 'out') filter.status = { $in: ['open', 'partly_returned'] };
  else if (status) filter.status = status;
  if (purpose) filter.purpose = purpose;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { 'party.name': pattern }, { 'party.company': pattern }, { orderNumber: pattern }];
  }
  const [items, total, godowns] = await Promise.all([
    DeliveryChallan.find(filter).sort({ challanDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    DeliveryChallan.countDocuments(filter),
    Godown.find({ organizationId: orgOf(req) }).select('name').lean(),
  ]);
  const names = new Map(godowns.map((g) => [String(g._id), g.name]));
  return { items: items.map((c) => serializeChallan(c, { godownName: names.get(String(c.godownId)) || '' })), pagination: { page, limit, total, hasNextPage: page * limit < total } };
}

// GET /erp/challans/:id
async function getChallan(req, id) {
  const challan = await challanOf(req, id);
  const [godown, invoice] = await Promise.all([
    Godown.findById(challan.godownId).select('name').lean(),
    challan.orderId ? TaxInvoice.findOne({ organizationId: orgOf(req), orderId: challan.orderId, kind: 'invoice' }).sort({ createdAt: -1 }).select('number status').lean() : null,
  ]);
  return serializeChallan(challan, { godownName: godown?.name || '', invoice: invoice ? { id: invoice._id, number: invoice.number, status: invoice.status } : null });
}

const PURPOSE_TEXT = { supply: 'Supply (invoice to follow)', approval: 'On approval', job_work: 'Job work', other: 'Not a supply' };

// GET /erp/challans/:id/pdf — the challan to go with the goods (GST Rule 55).
async function challanPdf(req, id) {
  const challan = await challanOf(req, id);
  const organization = await Organization.findById(challan.organizationId);
  const supply = supplyFor({ sellerStateCode: sellerStateCode(organization), buyerGstin: challan.party?.gstin, buyerStateCode: challan.party?.stateCode });
  const lines = challan.items.map((l) => ({ name: l.name, hsnSac: l.hsnSac, unit: l.unit, quantity: l.quantity, unitPricePaise: l.unitPricePaise, discountType: 'amount', discountValue: 0, gstRatePct: l.gstRatePct }));
  const priced = priceDocument(lines, supply, { roundOff: false });
  const t = challan.transport || {};
  const buffer = await renderDocumentPdf({
    organization,
    info: { title: `Delivery challan ${challan.number}` },
    title: 'DELIVERY CHALLAN',
    meta: [`No. ${challan.number}`, `Date: ${pdfDay(challan.challanDate)}`, `Purpose: ${PURPOSE_TEXT[challan.purpose] || challan.purpose}`],
    seller: sellerOf(organization),
    partyLabel: 'CONSIGNEE',
    billTo: challan.party || {},
    supply,
    items: priced.items,
    totals: priced.totals,
    totalLabel: 'Value',
    bank: false,
    notes: [
      [t.transporter && `Transporter: ${t.transporter}`, t.vehicleNumber && `Vehicle: ${t.vehicleNumber}`, t.lrNumber && `LR: ${t.lrNumber}`].filter(Boolean).join('  ·  '),
      challan.notes,
    ].filter(Boolean).join('\n'),
    notesTitle: 'Transport and note',
    watermark: challan.status === 'cancelled' ? 'CANCELLED' : '',
  });
  return { buffer, fileName: `${challan.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` };
}

// --- sales returns ------------------------------------------------------------------------------------------

// What of each product of an order went out through the stock ledger and is still out.
async function outByProduct(organizationId, orderId, session = null) {
  const moves = await StockMove.find({ organizationId, 'ref.kind': 'order', 'ref.id': orderId, kind: 'sale', reversedBy: null }).session(session);
  const out = new Map();
  for (const move of moves) {
    const key = String(move.productId);
    const entry = out.get(key) || { quantity: 0, moves: [] };
    entry.quantity = q3(entry.quantity - move.quantity - (move.returnedQty || 0));
    entry.moves.push(move);
    out.set(key, entry);
  }
  return out;
}

// GET /erp/returns/invoices?q — tax invoices that can take a return (not credited in full).
async function invoicesForReturn(req, { q = '', limit = 20 } = {}) {
  const filter = { organizationId: orgOf(req), kind: 'invoice', status: 'issued' };
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { orderNumber: pattern }, { 'billTo.name': pattern }, { 'billTo.company': pattern }, { 'billTo.phone': pattern }];
  }
  const found = await TaxInvoice.find(filter).sort({ invoiceDate: -1 }).limit(limit).select('number invoiceDate orderNumber billTo.name billTo.company totals.grandTotalPaise creditedPaise').lean();
  return found.map((i) => ({
    id: i._id, number: i.number, date: i.invoiceDate, orderNumber: i.orderNumber || '', customer: i.billTo?.company || i.billTo?.name || '',
    totalPaise: i.totals?.grandTotalPaise || 0, creditedPaise: i.creditedPaise || 0,
  }));
}

// GET /erp/returns/invoice/:id — its lines: how much can still be taken back, and how much of the
// goods went out with the order and can come back into stock.
async function invoiceForReturn(req, id) {
  const invoice = mongoose.isValidObjectId(id) ? await TaxInvoice.findOne({ _id: id, organizationId: orgOf(req), kind: 'invoice' }) : null;
  if (!invoice) throw httpError(404, 'NOT_FOUND', 'Invoice not found');
  const left = invoices.remainingOf(invoice);
  const [out, products] = await Promise.all([
    outByProduct(orgOf(req), invoice.orderId),
    Product.find({ organizationId: orgOf(req), _id: { $in: invoice.items.map((i) => i.productId).filter(Boolean) } }).select('unit units tracking').lean(),
  ]);
  const productOf = new Map(products.map((p) => [String(p._id), p]));
  return {
    invoice: invoices.serializeInvoice(invoice),
    lines: invoice.items.map((item, index) => {
      const product = item.productId ? productOf.get(String(item.productId)) : null;
      const factor = product ? factorOf(product, item.unit) || 1 : 1;
      const stockOut = product ? q3((out.get(String(item.productId))?.quantity || 0) / factor) : 0;
      return {
        index, name: item.name, unit: item.unit || '', quantity: item.quantity, unitPricePaise: item.unitPricePaise, gstRatePct: item.gstRatePct,
        productId: item.productId || null, tracking: product?.tracking || 'none', leftQty: left[index].quantity, stockOutQty: stockOut,
      };
    }),
  };
}

function serializeReturn(r, extra = {}) {
  const x = plain(r);
  return {
    id: x._id, number: x.number, returnDate: x.returnDate, invoiceId: x.invoiceId, invoiceNumber: x.invoiceNumber, creditNoteId: x.creditNoteId || null,
    creditNoteNumber: x.creditNoteNumber || '', orderId: x.orderId || null, orderNumber: x.orderNumber || '', contactId: x.contactId || null,
    customerName: x.customerName || '', restock: Boolean(x.restock), godownId: x.godownId || null, lines: x.lines || [], totalPaise: x.totalPaise || 0,
    reason: x.reason || '', stockError: x.stockError || '', createdByName: x.createdByName || '', createdAt: x.createdAt,
    ...extra,
  };
}

// POST /erp/returns — { invoiceId, lines: [{ index, quantity, serials? }], restock, godownId?, reason }:
// the credit note, and the goods back into stock (into their own godown, or godownId).
async function createReturn(req, body) {
  const organizationId = orgOf(req);
  const invoice = mongoose.isValidObjectId(body.invoiceId) ? await TaxInvoice.findOne({ _id: body.invoiceId, organizationId, kind: 'invoice' }) : null;
  if (!invoice) throw httpError(404, 'NOT_FOUND', 'Invoice not found');
  const restock = body.restock !== false;
  const godown = restock && body.godownId ? await purchase.godownOf(req, body.godownId) : null;
  const products = new Map((await Product.find({ organizationId, _id: { $in: invoice.items.map((i) => i.productId).filter(Boolean) } }).select('name unit units tracking').lean()).map((p) => [String(p._id), p]));
  const wanted = body.lines.filter((l) => Number(l.quantity) > 0);
  if (!wanted.length) throw httpError(422, 'NOTHING_BACK', 'Enter what came back on at least one line.');
  // The goods must have gone out with the order (through the stock ledger) to come back into stock.
  if (restock) {
    const out = await outByProduct(organizationId, invoice.orderId);
    const need = new Map();
    for (const line of wanted) {
      const item = invoice.items[line.index];
      if (!item?.productId) continue;
      const product = products.get(String(item.productId));
      if (!product) continue;
      const key = String(item.productId);
      need.set(key, q3((need.get(key) || 0) + Number(line.quantity) * (factorOf(product, item.unit) || 1)));
    }
    for (const [key, quantity] of need) {
      const there = out.get(key)?.quantity || 0;
      if (quantity > there + EPSILON) {
        throw httpError(409, 'NOT_OUT', `${products.get(key).name}: only ${there} ${products.get(key).unit} went out with this order and have not come back. Untick "Goods come back into stock" for the rest.`, [{ field: 'lines', message: String(there) }]);
      }
    }
  }
  const { creditNote, warnings } = await invoices.creditNote(req, invoice._id, { lines: wanted.map((l) => ({ index: l.index, quantity: Number(l.quantity) })), reason: body.reason || 'Goods returned' });
  const date = new Date();
  const base = {
    organizationId, returnDate: date, invoiceId: invoice._id, invoiceNumber: invoice.number, creditNoteId: creditNote.id, creditNoteNumber: creditNote.number,
    orderId: invoice.orderId, orderNumber: invoice.orderNumber || '', contactId: invoice.contactId, customerName: invoice.billTo?.company || invoice.billTo?.name || '',
    godownId: godown?._id, totalPaise: creditNote.totals?.grandTotalPaise || 0, reason: body.reason || '', createdById: req.user?._id, createdByName: req.user?.name || '',
  };
  const linesOf = (restocked = new Map()) => wanted.map((l) => {
    const item = invoice.items[l.index];
    const back = restocked.get(l.index) || { quantity: 0, valuePaise: 0 };
    return { lineIndex: l.index, productId: item.productId, name: item.name, unit: item.unit || '', quantity: Number(l.quantity), restocked: back.quantity, valuePaise: back.valuePaise };
  });
  let saved;
  let made = [];
  let stockError = '';
  try {
    await mongoose.connection.transaction(async (session) => {
      made = [];
      const id = new mongoose.Types.ObjectId();
      const { number, financialYear: year } = await purchase.numberFor(organizationId, 'sales_return', date, session);
      const restocked = new Map();
      if (restock) {
        const out = await outByProduct(organizationId, invoice.orderId, session);
        for (const line of wanted) {
          const item = invoice.items[line.index];
          const product = item?.productId && products.get(String(item.productId));
          if (!product) continue;
          const factor = factorOf(product, item.unit) || 1;
          const moves = await inventory.bringBack(organizationId, out.get(String(item.productId))?.moves || [], q3(Number(line.quantity) * factor), {
            by: by(req), ref: { kind: 'return', id, number: creditNote.number }, group: id, at: date, note: `${creditNote.number} · ${base.customerName}`,
          }, { kind: 'sale_return', serials: line.serials, godownId: godown?._id }, session);
          made.push(...moves);
          restocked.set(line.index, { quantity: Number(line.quantity), valuePaise: moves.reduce((sum, m) => sum + m.valuePaise, 0) });
        }
      }
      [saved] = await SalesReturn.create([{ _id: id, number, financialYear: year, restock, lines: linesOf(restocked), ...base }], { session });
    });
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) throw error;
    // The credit note stands (a GST document); the goods are left for a stock entry.
    stockError = error.message;
    made = [];
    await mongoose.connection.transaction(async (session) => {
      const { number, financialYear: year } = await purchase.numberFor(organizationId, 'sales_return', date, session);
      [saved] = await SalesReturn.create([{ number, financialYear: year, restock: false, lines: linesOf(), stockError, ...base }], { session });
    });
  }
  if (made.length) await inventory.checkLowStock(organizationId, made.map((m) => m.productId));
  await audit(req, { action: 'sales_return.created', entityType: 'SalesReturn', entityId: saved._id, changes: { number: saved.number, creditNote: creditNote.number, restock: saved.restock } });
  return {
    salesReturn: serializeReturn(saved), creditNote,
    warnings: [...(warnings || []), ...(stockError ? [{ code: 'STOCK_NOT_BACK', message: `The credit note is made, but the goods are not back in stock: ${stockError} Add them with a stock entry.` }] : [])],
  };
}

// GET /erp/returns
async function listReturns(req, { q = '', from, to, page = 1, limit = 50 } = {}) {
  const filter = { organizationId: orgOf(req), ...purchase.rangeOf('returnDate', from, to) };
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { invoiceNumber: pattern }, { creditNoteNumber: pattern }, { customerName: pattern }, { orderNumber: pattern }];
  }
  const [items, total] = await Promise.all([
    SalesReturn.find(filter).sort({ returnDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    SalesReturn.countDocuments(filter),
  ]);
  return { items: items.map((r) => serializeReturn(r)), pagination: { page, limit, total, hasNextPage: page * limit < total } };
}

// GET /erp/returns/:id
async function getReturn(req, id) {
  const found = mongoose.isValidObjectId(id) ? await SalesReturn.findOne({ _id: id, organizationId: orgOf(req) }).lean() : null;
  if (!found) throw httpError(404, 'NOT_FOUND', 'Sales return not found');
  const godown = found.godownId ? await Godown.findById(found.godownId).select('name').lean() : null;
  return serializeReturn(found, { godownName: godown?.name || '' });
}

module.exports = {
  context, products, customers, counterSale, counterSales,
  createChallan, returnChallan, invoiceChallan, reopenChallan, cancelChallan, listChallans, getChallan, challanPdf,
  invoicesForReturn, invoiceForReturn, createReturn, listReturns, getReturn, oid,
};
