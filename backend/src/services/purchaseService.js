const mongoose = require('mongoose');
const Supplier = require('../models/Supplier');
const PurchaseBill = require('../models/PurchaseBill');
const SupplierPayment = require('../models/SupplierPayment');
const PurchaseOrder = require('../models/PurchaseOrder');
const Product = require('../models/Product');
const Godown = require('../models/Godown');
const Contact = require('../models/Contact');
const Organization = require('../models/Organization');
const inventory = require('./inventoryService');
const { sellerStateCode, billingOf } = require('./organizationService');
const { priceDocument } = require('../utils/gst');
const { stateCodeFor, stateName, isUnionTerritory } = require('../constants/gst');
const { normalizeGstin, stateCodeFromGstin } = require('../utils/gstin');
const { normalizePhone } = require('../utils/phone');
const { nextSequence } = require('../utils/counter');
const { financialYear } = require('../utils/money');
const { indiaDate } = require('../utils/dates');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Purchase (Phase 1C of docs/SUITE_10_PHASES_PLAN.md; D158; docs/ERP.md section 5).
// This file: what the purchase documents share (their numbers and dates, the GST of a purchase,
// priced lines), the suppliers, what is owed to each (settle) and the payables. Purchase orders and
// goods receipts: purchaseOrderService.js; bills, debit notes and payments: purchaseBillService.js.
//
// What is owed to a supplier is worked out again from its documents whenever one changes (settle):
// its opening balance and bills are what the company owes; debit notes and payments settle them —
// a debit note its own bill first, a payment the bills chosen with it first — and then the oldest
// first. What is left over (paid ahead) waits as an advance and settles the next bills as they come.

const { EPSILON, q3 } = inventory;
const DAY_MS = 24 * 60 * 60 * 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const orgOf = (req) => req.tenant.organizationId;
const by = (req) => ({ memberId: req.member?._id, name: req.user?.name || req.user?.email || '' });
const creator = (req) => ({ createdById: req.user?._id, createdByName: req.user?.name || req.user?.email || '' });
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (doc) => (doc?.toObject ? doc.toObject() : doc);

// Work in one transaction (retried as a whole when MongoDB asks): its result.
async function transaction(work) {
  let result;
  await mongoose.connection.transaction(async (session) => {
    result = await work(session);
  });
  return result;
}

// --- days ------------------------------------------------------------------------------------------

const today = () => indiaDate(0);
const indiaStart = (day) => new Date(`${day}T00:00:00+05:30`);
// A document's day (YYYY-MM-DD in India) is kept as midday there, the same day everywhere.
const dayToDate = (day) => new Date(`${day}T12:00:00+05:30`);
const dayOf = (date) => (date ? indiaDate(0, new Date(date)) : '');

function documentDate(day, field = 'date') {
  if (!day) return dayToDate(today());
  if (day > today()) throw httpError(422, 'DATE_IN_FUTURE', 'The date cannot be after today.', [{ field, message: 'after today' }]);
  return dayToDate(day);
}
// When goods came in or went out: now for today, else midday of that day.
const stockMoment = (day) => (!day || day === today() ? new Date() : documentDate(day, 'receivedOn'));

function rangeOf(field, from, to) {
  if (!from && !to) return {};
  return { [field]: { ...(from && { $gte: indiaStart(from) }), ...(to && { $lt: new Date(indiaStart(to).getTime() + DAY_MS) }) } };
}

// --- numbers ---------------------------------------------------------------------------------------

// PO/26-27/0001: a series per kind and financial year (April–March), in the caller's transaction.
const PREFIX = Object.freeze({ po: 'PO', grn: 'GRN', bill: 'PB', debit_note: 'DN', payment: 'PAY', challan: 'DC', sales_return: 'SR', production: 'PRD' }); // DC, SR: 1D (D159); PRD: 1F (D162)
async function numberFor(organizationId, kind, date, session) {
  const year = financialYear(date);
  const seq = await nextSequence(organizationId, `erp.${kind}.${year}`, { session });
  return { number: `${PREFIX[kind]}/${year.slice(2)}/${String(seq).padStart(4, '0')}`, financialYear: year };
}

// --- GST of a purchase -------------------------------------------------------------------------------

// The supplier supplies; the place of supply is the company's own state. Same state: CGST + SGST
// (UTGST in a Union Territory), another state: IGST. interState given: as on the supplier's bill.
function supplyOf(organization, supplier, interState) {
  const ours = sellerStateCode(organization) || '';
  const theirs = stateCodeFromGstin(supplier?.gstin) || stateCodeFor(supplier?.stateCode) || '';
  const warnings = [];
  if (!ours) warnings.push({ code: 'COMPANY_STATE_UNKNOWN', message: 'Add your GSTIN or state in Settings → Company, so the right GST is worked out.' });
  if (!theirs) warnings.push({ code: 'SUPPLIER_STATE_ASSUMED', message: 'The supplier\'s state is not known, so your own state is assumed (CGST + SGST). Add their GSTIN or state.' });
  const derived = Boolean(ours && theirs && ours !== theirs);
  const inter = typeof interState === 'boolean' ? interState : derived;
  return {
    sellerStateCode: theirs, placeOfSupplyCode: ours, placeOfSupply: stateName(ours), interState: inter, zeroRated: false,
    taxLabel: !inter && isUnionTerritory(ours) ? 'UTGST' : 'SGST', stateAssumed: !theirs, warnings,
  };
}

// --- lines -----------------------------------------------------------------------------------------------

// How many of the product's own unit one of this unit is (a box of 12): null for a unit it does not have.
const factorOf = (product, unit) => (!unit || unit === product.unit ? 1 : (product.units || []).find((u) => u.name === unit)?.factor || null);

async function productsFor(req, ids, session = null) {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (!wanted.length) return new Map();
  const products = await Product.find({ organizationId: orgOf(req), _id: { $in: wanted }, deletedAt: null }).session(session);
  return new Map(products.map((p) => [String(p._id), p]));
}

// A line as typed, with what its product gives: the name, HSN, unit, GST rate and the usual buying
// rate (per the unit chosen). A line without a product (freight, a service) is fine on a bill.
function lineOf(item, product, index) {
  if (item.productId && !product) throw httpError(404, 'NOT_FOUND', `Line ${index + 1}: product not found.`);
  const name = String(item.name || product?.name || '').trim();
  if (!name) throw httpError(422, 'LINE_NAME_REQUIRED', `Line ${index + 1}: enter what it is.`, [{ field: `items.${index}.name`, message: 'required' }]);
  let unit = String(item.unit || '').trim();
  if (product) {
    if (!unit) unit = product.unit || '';
    if (!factorOf(product, unit)) throw httpError(422, 'UNKNOWN_UNIT', `${product.name} has no unit "${unit}".`);
  }
  const usual = product?.purchasePricePaise != null ? Math.round(product.purchasePricePaise * factorOf(product, unit)) : 0;
  return {
    ...(product && { productId: product._id }),
    name,
    hsnSac: String(item.hsnSac ?? product?.hsnSac ?? '').trim(),
    unit,
    quantity: q3(item.quantity),
    unitPricePaise: item.unitPricePaise ?? usual,
    discountType: item.discountType === 'amount' ? 'amount' : 'percent',
    discountValue: item.discountValue || 0,
    gstRatePct: item.gstRatePct ?? product?.gstRatePct ?? 0,
    ...(item.poLineId && { poLineId: item.poLineId }),
    ...(item.batchNo && { batchNo: String(item.batchNo).trim() }),
    ...(item.expiry && { expiry: new Date(item.expiry) }),
    ...(item.serials?.length && { serials: item.serials }),
  };
}

// Priced lines and totals; roundOffPaise given: the round off as on the supplier's bill.
function price(organization, lines, supply, roundOffPaise) {
  const exact = Number.isInteger(roundOffPaise);
  const result = priceDocument(lines, supply, { roundOff: exact ? false : billingOf(organization).roundOff });
  if (exact) {
    result.totals.roundOffPaise = roundOffPaise;
    result.totals.grandTotalPaise += roundOffPaise;
  }
  return result;
}

function serializeLine(line) {
  const l = plain(line);
  return {
    id: l._id, productId: l.productId || null, name: l.name, hsnSac: l.hsnSac || '', unit: l.unit || '', quantity: l.quantity,
    unitPricePaise: l.unitPricePaise, discountType: l.discountType, discountValue: l.discountValue, gstRatePct: l.gstRatePct,
    subtotalPaise: l.subtotalPaise, discountPaise: l.discountPaise, taxablePaise: l.taxablePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise,
    igstPaise: l.igstPaise, taxPaise: l.taxPaise, totalPaise: l.totalPaise, receivedQty: l.receivedQty || 0, poLineId: l.poLineId || null,
    batchNo: l.batchNo || '', expiry: l.expiry || null, serials: l.serials || [],
  };
}

// --- godowns ------------------------------------------------------------------------------------------

async function godownOf(req, id, session = null) {
  if (!id) return inventory.defaultGodown(orgOf(req), session);
  const godown = mongoose.isValidObjectId(id) ? await Godown.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!godown) throw httpError(404, 'GODOWN_NOT_FOUND', 'Godown not found');
  if (!godown.active) throw httpError(409, 'GODOWN_ARCHIVED', `${godown.name} is archived.`);
  return godown;
}

// --- what the forms need ------------------------------------------------------------------------------

// GET /erp/purchase/context — the godowns goods can come into, the company's GST state, rounding.
async function context(req) {
  await inventory.ensureInventory(orgOf(req));
  const [organization, godowns] = await Promise.all([
    Organization.findById(orgOf(req)).lean(),
    Godown.find({ organizationId: orgOf(req), active: true }).sort({ isDefault: -1, name: 1 }).select('name isDefault').lean(),
  ]);
  const code = sellerStateCode(organization) || '';
  return {
    godowns: godowns.map((g) => ({ id: g._id, name: g.name, isDefault: Boolean(g.isDefault) })),
    company: { name: organization?.name || '', stateCode: code, state: stateName(code), gstin: organization?.gstin || '' },
    roundOff: billingOf(organization).roundOff,
  };
}

// GET /erp/purchase/products — q: name, SKU or barcode; code: a scanned barcode or SKU (exact).
async function products(req, { q = '', code = '', limit = 10, ids } = {}) {
  const filter = { organizationId: orgOf(req), deletedAt: null, active: { $ne: false } };
  if (ids) filter._id = { $in: ids.split(',') };
  else if (code) filter.$or = [{ barcode: code }, { sku: code }];
  else if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: pattern }, { sku: pattern }, { barcode: q }];
  }
  const items = await Product.find(filter).sort({ name: 1 }).limit(ids ? 100 : code ? 1 : limit).select('name sku barcode unit units tracking hsnSac gstRatePct purchasePricePaise stockQty').lean();
  return items.map((p) => ({
    id: p._id, name: p.name, sku: p.sku || '', barcode: p.barcode || '', unit: p.unit || '', units: p.units || [], tracking: p.tracking || 'none',
    hsnSac: p.hsnSac || '', gstRatePct: p.gstRatePct || 0, purchasePricePaise: p.purchasePricePaise ?? null, quantity: typeof p.stockQty === 'number' ? p.stockQty : null,
  }));
}

// --- suppliers -----------------------------------------------------------------------------------------

const SUPPLIER_FIELDS = ['name', 'contactPerson', 'phone', 'email', 'gstin', 'stateCode', 'address', 'city', 'postalCode', 'creditDays', 'openingBalancePaise', 'notes'];

function serializeSupplier(s) {
  const code = stateCodeFromGstin(s.gstin) || s.stateCode || '';
  return {
    id: s._id, name: s.name, contactPerson: s.contactPerson || '', phone: s.phone || '', email: s.email || '', gstin: s.gstin || '',
    stateCode: code, state: stateName(code), address: s.address || '', city: s.city || '', postalCode: s.postalCode || '',
    creditDays: s.creditDays || 0, openingBalancePaise: s.openingBalancePaise || 0,
    bank: { accountName: s.bank?.accountName || '', accountNumber: s.bank?.accountNumber || '', ifsc: s.bank?.ifsc || '', upiId: s.bank?.upiId || '' },
    notes: s.notes || '', contactId: s.contactId || null, active: s.active !== false,
    balancePaise: s.balancePaise || 0, duePaise: s.duePaise || 0, creditPaise: s.creditPaise || 0, openingDuePaise: s.openingDuePaise || 0,
    createdAt: s.createdAt,
  };
}

// The supplier as it is on a document (its name, GSTIN and address that day).
function snapshotOf(supplier) {
  const code = stateCodeFromGstin(supplier.gstin) || supplier.stateCode || '';
  return {
    name: supplier.name, gstin: supplier.gstin || '', stateCode: code, state: stateName(code), address: supplier.address || '',
    city: supplier.city || '', phone: supplier.phone || '', email: supplier.email || '',
  };
}

async function supplierOf(req, id, { active = true, session = null } = {}) {
  const supplier = mongoose.isValidObjectId(id) ? await Supplier.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!supplier) throw httpError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
  if (active && supplier.active === false) throw httpError(409, 'SUPPLIER_ARCHIVED', `${supplier.name} is archived. Bring it back first.`);
  return supplier;
}

// The details as they will be kept: a GSTIN decides the state; a number is kept as +91….
function cleanSupplier(body) {
  const fields = {};
  for (const key of SUPPLIER_FIELDS) if (body[key] !== undefined) fields[key] = typeof body[key] === 'string' ? body[key].trim() : body[key];
  if (fields.gstin !== undefined) {
    fields.gstin = normalizeGstin(fields.gstin);
    const fromGstin = stateCodeFromGstin(fields.gstin);
    if (fromGstin) fields.stateCode = fromGstin;
  }
  if (fields.stateCode !== undefined && fields.stateCode !== '') {
    const code = stateCodeFor(fields.stateCode);
    if (!code) throw httpError(422, 'STATE_UNKNOWN', 'Choose the supplier\'s state.', [{ field: 'stateCode', message: 'unknown' }]);
    fields.stateCode = code;
  }
  if (fields.phone) {
    const phone = normalizePhone(fields.phone);
    if (!phone) throw httpError(422, 'PHONE_INVALID', 'Enter a mobile number with 10 digits (or +country code).', [{ field: 'phone', message: 'invalid' }]);
    fields.phone = phone;
  }
  if (body.bank) fields.bank = { accountName: '', accountNumber: '', ifsc: '', upiId: '', ...body.bank };
  return fields;
}

async function assertNotTaken(req, { name, gstin, contactId }, exceptId) {
  const others = { organizationId: orgOf(req), active: true, ...(exceptId && { _id: { $ne: exceptId } }) };
  if (contactId) {
    const same = await Supplier.findOne({ ...others, contactId }).select('name').lean();
    if (same) throw httpError(409, 'CONTACT_IS_SUPPLIER', `This contact is already the supplier ${same.name}.`, [{ field: 'contactId', message: String(same._id) }]);
  }
  if (gstin) {
    const same = await Supplier.findOne({ ...others, gstin }).select('name').lean();
    if (same) throw httpError(409, 'SUPPLIER_EXISTS', `${same.name} already has this GSTIN.`, [{ field: 'gstin', message: String(same._id) }]);
  }
  if (name) {
    const same = await Supplier.findOne({ ...others, name: new RegExp(`^${escapeRegex(name)}$`, 'i') }).select('name').lean();
    if (same) throw httpError(409, 'SUPPLIER_EXISTS', `There is already a supplier called ${same.name}.`, [{ field: 'name', message: String(same._id) }]);
  }
}

// A CRM contact as a supplier too (a contact can be a customer, a supplier or both): its details
// fill what was not typed.
async function fromContact(req, contactId) {
  const contact = mongoose.isValidObjectId(contactId) ? await Contact.findOne({ _id: contactId, organizationId: orgOf(req), deletedAt: null }).lean() : null;
  if (!contact) throw httpError(404, 'NOT_FOUND', 'Contact not found');
  return {
    name: contact.company || contact.name || '', contactPerson: contact.company ? contact.name || '' : '', phone: contact.phone || '',
    email: contact.email || '', gstin: contact.gstin || '', stateCode: contact.stateCode || stateCodeFor(contact.state) || '',
    address: contact.address || '', city: contact.city || '',
  };
}

async function createSupplier(req, body) {
  const base = body.contactId ? await fromContact(req, body.contactId) : {};
  const typed = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== '' && value !== undefined));
  const fields = cleanSupplier({ ...base, ...typed });
  if (!fields.name) throw httpError(422, 'NAME_REQUIRED', 'Enter the supplier\'s name.', [{ field: 'name', message: 'required' }]);
  await assertNotTaken(req, { name: fields.name, gstin: fields.gstin, contactId: body.contactId });
  const supplier = await Supplier.create({ organizationId: orgOf(req), ...fields, ...(body.contactId && { contactId: body.contactId }), createdById: req.user?._id });
  await settle(orgOf(req), supplier._id);
  await audit(req, { action: 'supplier.created', entityType: 'Supplier', entityId: supplier._id, changes: { name: supplier.name } });
  return serializeSupplier(await Supplier.findById(supplier._id).lean());
}

async function updateSupplier(req, id, body) {
  const supplier = await supplierOf(req, id, { active: false });
  const fields = cleanSupplier(body);
  if (body.active === true && supplier.active === false) await assertNotTaken(req, { name: fields.name || supplier.name, gstin: fields.gstin ?? supplier.gstin }, supplier._id);
  else await assertNotTaken(req, { name: fields.name, gstin: fields.gstin }, supplier._id);
  if (fields.name === '') throw httpError(422, 'NAME_REQUIRED', 'Enter the supplier\'s name.', [{ field: 'name', message: 'required' }]);
  supplier.set(fields);
  if (body.active !== undefined) supplier.active = body.active;
  await supplier.save();
  if (body.openingBalancePaise !== undefined) await settle(orgOf(req), supplier._id);
  await audit(req, { action: body.active === false ? 'supplier.archived' : 'supplier.updated', entityType: 'Supplier', entityId: supplier._id, changes: Object.keys(body) });
  return serializeSupplier(await Supplier.findById(supplier._id).lean());
}

// GET /erp/suppliers — q: name, person, phone, GSTIN or city; status active | archived | due | all.
async function listSuppliers(req, { q = '', status = 'active', page = 1, limit = 50 } = {}) {
  const filter = { organizationId: orgOf(req) };
  if (status === 'active') filter.active = true;
  if (status === 'archived') filter.active = false;
  if (status === 'due') filter.duePaise = { $gt: 0 };
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    const digits = q.replace(/\D/g, '');
    filter.$or = [{ name: pattern }, { contactPerson: pattern }, { gstin: pattern }, { city: pattern }, ...(digits.length >= 4 ? [{ phone: new RegExp(digits) }] : [])];
  }
  const [items, total, sums] = await Promise.all([
    Supplier.find(filter).sort(status === 'due' ? { duePaise: -1, name: 1 } : { name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    Supplier.countDocuments(filter),
    Supplier.aggregate([{ $match: { organizationId: oid(orgOf(req)), active: true } }, { $group: { _id: null, suppliers: { $sum: 1 }, duePaise: { $sum: '$duePaise' }, creditPaise: { $sum: '$creditPaise' } } }]),
  ]);
  return {
    items: items.map(serializeSupplier),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
    totals: { suppliers: sums[0]?.suppliers || 0, duePaise: sums[0]?.duePaise || 0, creditPaise: sums[0]?.creditPaise || 0 },
  };
}

// GET /erp/suppliers/:id — the supplier, its bills still to pay and its open orders.
async function getSupplier(req, id) {
  const supplier = await supplierOf(req, id, { active: false });
  const [bills, orders] = await Promise.all([
    PurchaseBill.find({ organizationId: orgOf(req), supplierId: supplier._id, kind: 'bill', status: { $in: ['unpaid', 'partly_paid'] } }).sort({ dueDate: 1 }).limit(100)
      .select('number supplierInvoiceNo billDate dueDate payablePaise debitedPaise paidPaise status').lean(),
    PurchaseOrder.find({ organizationId: orgOf(req), supplierId: supplier._id, status: { $in: ['open', 'sent', 'partly_received'] } }).sort({ orderDate: -1 }).limit(50)
      .select('number orderDate expectedDate status totals.grandTotalPaise').lean(),
  ]);
  return {
    supplier: serializeSupplier(supplier),
    dueBills: bills.map((b) => ({
      id: b._id, number: b.number, supplierInvoiceNo: b.supplierInvoiceNo, billDate: b.billDate, dueDate: b.dueDate, status: b.status,
      payablePaise: b.payablePaise, duePaise: b.payablePaise - (b.debitedPaise || 0) - (b.paidPaise || 0),
    })),
    openOrders: orders.map((o) => ({ id: o._id, number: o.number, orderDate: o.orderDate, expectedDate: o.expectedDate, status: o.status, totalPaise: o.totals?.grandTotalPaise || 0 })),
  };
}

// --- what is owed (settle) ----------------------------------------------------------------------------

// Works out again, from all its documents, what each bill of a supplier still needs, where each
// payment went and what is left as an advance (in the caller's transaction, or on its own).
async function settle(organizationId, supplierId, session = null) {
  const supplier = await Supplier.findOne({ _id: supplierId, organizationId }).session(session);
  if (!supplier) return null;
  const [docs, payments] = await Promise.all([
    PurchaseBill.find({ organizationId, supplierId, status: { $ne: 'cancelled' } }).sort({ billDate: 1, createdAt: 1, _id: 1 }).session(session),
    SupplierPayment.find({ organizationId, supplierId, status: 'done' }).sort({ paidAt: 1, createdAt: 1, _id: 1 }).session(session),
  ]);
  const bills = docs.filter((d) => d.kind === 'bill');
  const notes = docs.filter((d) => d.kind === 'debit_note');
  const opening = Math.round(supplier.openingBalancePaise || 0);

  // What is owed, oldest first: the opening balance, then each bill.
  const openingDue = { opening: true, due: Math.max(opening, 0), debited: 0, paid: 0 };
  const dues = [openingDue];
  const byBill = new Map();
  for (const bill of bills) {
    const item = { bill, due: Math.max(bill.payablePaise || 0, 0), debited: 0, paid: 0 };
    dues.push(item);
    byBill.set(String(bill._id), item);
  }
  const take = (item, amount, field) => {
    const part = Math.min(amount, item.due);
    item.due -= part;
    item[field] += part;
    return part;
  };
  const oldestFirst = (amount, field, record) => {
    let left = amount;
    for (const item of dues) {
      if (left <= 0) break;
      if (item.due <= 0) continue;
      const part = take(item, left, field);
      left -= part;
      if (record) record(item, part);
    }
    return left;
  };

  // 1. A debit note against a bill settles that bill.
  const noteLeft = new Map();
  for (const note of notes) {
    let left = Math.max(note.payablePaise || 0, 0);
    const item = note.billId && byBill.get(String(note.billId));
    if (item) left -= take(item, left, 'debited');
    noteLeft.set(String(note._id), left);
  }
  // 2. A payment settles the bills chosen with it.
  const paymentLeft = new Map();
  const allocations = new Map(payments.map((p) => [String(p._id), new Map()]));
  const recordFor = (payment) => (item, part) => {
    const list = allocations.get(String(payment._id));
    const key = item.opening ? 'opening' : String(item.bill._id);
    const entry = list.get(key) || (item.opening ? { opening: true, billNumber: '', amountPaise: 0 } : { billId: item.bill._id, billNumber: item.bill.number, amountPaise: 0 });
    entry.amountPaise += part;
    list.set(key, entry);
  };
  for (const payment of payments) {
    let left = Math.round(payment.amountPaise || 0);
    const record = recordFor(payment);
    for (const billId of payment.forBillIds || []) {
      const item = byBill.get(String(billId));
      if (!item || left <= 0) continue;
      const part = take(item, left, 'paid');
      left -= part;
      if (part) record(item, part);
    }
    paymentLeft.set(String(payment._id), left);
  }
  // 3. Debit notes against no bill (and what is left of the others), then paid-ahead opening, oldest first.
  const noteUsed = new Map();
  for (const note of notes) {
    const left = oldestFirst(noteLeft.get(String(note._id)), 'debited');
    noteUsed.set(String(note._id), Math.max(note.payablePaise || 0, 0) - left);
    noteLeft.set(String(note._id), left);
  }
  const openingCreditLeft = oldestFirst(Math.max(-opening, 0), 'paid');
  // 4. The rest of each payment, oldest first; what is still left is an advance.
  for (const payment of payments) paymentLeft.set(String(payment._id), oldestFirst(paymentLeft.get(String(payment._id)), 'paid', recordFor(payment)));

  // Write what changed.
  for (const item of dues) {
    if (item.opening) continue;
    const { bill } = item;
    const status = item.due <= 0 ? 'paid' : item.debited + item.paid > 0 ? 'partly_paid' : 'unpaid';
    if (bill.debitedPaise !== item.debited || bill.paidPaise !== item.paid || bill.status !== status) {
      await PurchaseBill.updateOne({ _id: bill._id }, { $set: { debitedPaise: item.debited, paidPaise: item.paid, status } }, { session });
    }
  }
  for (const note of notes) {
    const used = noteUsed.get(String(note._id));
    const whole = Math.max(note.payablePaise || 0, 0);
    // A debit note: paid = set against bills in full, partly_paid = some of it, unpaid = not yet.
    const status = used >= whole ? 'paid' : used > 0 ? 'partly_paid' : 'unpaid';
    if (note.debitedPaise !== used || note.status !== status) await PurchaseBill.updateOne({ _id: note._id }, { $set: { debitedPaise: used, status } }, { session });
  }
  let advances = 0;
  for (const payment of payments) {
    const list = [...allocations.get(String(payment._id)).values()];
    const advancePaise = paymentLeft.get(String(payment._id));
    advances += advancePaise;
    const same = payment.advancePaise === advancePaise && JSON.stringify(plain(payment.allocations || []).map((a) => [String(a.billId || ''), Boolean(a.opening), a.amountPaise]))
      === JSON.stringify(list.map((a) => [String(a.billId || ''), Boolean(a.opening), a.amountPaise]));
    if (!same) await SupplierPayment.updateOne({ _id: payment._id }, { $set: { allocations: list, advancePaise } }, { session });
  }
  const duePaise = dues.reduce((sum, item) => sum + Math.max(item.due, 0), 0);
  const creditPaise = [...noteLeft.values()].reduce((sum, left) => sum + left, 0) + openingCreditLeft + advances;
  const totals = { duePaise, creditPaise, balancePaise: duePaise - creditPaise, openingDuePaise: openingDue.due };
  await Supplier.updateOne({ _id: supplier._id }, { $set: totals }, { session });
  return totals;
}

// --- a supplier's ledger -----------------------------------------------------------------------------

const MODE_LABEL = { cash: 'Cash', bank: 'Bank transfer', upi: 'UPI', cheque: 'Cheque', other: 'Other' };

// GET /erp/suppliers/:id/ledger — every bill, debit note and payment with the running balance (owed +).
async function ledger(req, id, { from, to } = {}) {
  const supplier = await supplierOf(req, id, { active: false });
  const scope = { organizationId: orgOf(req), supplierId: supplier._id };
  const [docs, payments] = await Promise.all([
    PurchaseBill.find({ ...scope, status: { $ne: 'cancelled' } }).select('kind number supplierInvoiceNo billDate payablePaise billNumber reason createdAt').lean(),
    SupplierPayment.find({ ...scope, status: 'done' }).select('number paidAt amountPaise mode reference createdAt').lean(),
  ]);
  const entries = [
    ...docs.map((d) => ({
      id: d._id, at: d.billDate, createdAt: d.createdAt, kind: d.kind, number: d.number,
      detail: d.kind === 'bill' ? d.supplierInvoiceNo || '' : [d.billNumber, d.reason].filter(Boolean).join(' · '),
      owedPaise: d.kind === 'bill' ? d.payablePaise : 0, settledPaise: d.kind === 'debit_note' ? d.payablePaise : 0,
    })),
    ...payments.map((p) => ({
      id: p._id, at: p.paidAt, createdAt: p.createdAt, kind: 'payment', number: p.number, mode: p.mode, reference: p.reference || '',
      detail: [MODE_LABEL[p.mode], p.reference].filter(Boolean).join(' · '), owedPaise: 0, settledPaise: p.amountPaise,
    })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at) || new Date(a.createdAt) - new Date(b.createdAt));
  const start = from ? indiaStart(from) : null;
  const end = to ? new Date(indiaStart(to).getTime() + DAY_MS) : null;
  let balance = Math.round(supplier.openingBalancePaise || 0);
  let openingPaise = balance;
  const rows = [];
  for (const entry of entries) {
    const at = new Date(entry.at);
    if (end && at >= end) continue;
    balance += entry.owedPaise - entry.settledPaise;
    if (start && at < start) {
      openingPaise = balance;
      continue;
    }
    rows.push({ ...entry, balancePaise: balance });
  }
  return { supplier: serializeSupplier(supplier), openingPaise, entries: rows, closingPaise: balance };
}

// --- payables -------------------------------------------------------------------------------------------

const AGE_BUCKETS = Object.freeze([['not_due', 0], ['1-30', 30], ['31-60', 60], ['60+', Infinity]]);

// What the company owes its suppliers, by how late it is (the bills' due dates; an opening balance
// is due from the day the supplier was added).
async function payablesOf(organizationId, now = new Date()) {
  const [bills, openings, credit] = await Promise.all([
    PurchaseBill.find({ organizationId, kind: 'bill', status: { $in: ['unpaid', 'partly_paid'] } })
      .select('supplierId supplier.name number supplierInvoiceNo billDate dueDate payablePaise debitedPaise paidPaise').lean(),
    Supplier.find({ organizationId, openingDuePaise: { $gt: 0 } }).select('name openingDuePaise createdAt').lean(),
    Supplier.aggregate([{ $match: { organizationId: oid(organizationId), creditPaise: { $gt: 0 } } }, { $group: { _id: null, creditPaise: { $sum: '$creditPaise' }, suppliers: { $sum: 1 } } }]),
  ]);
  const todayStart = indiaStart(indiaDate(0, now)).getTime();
  const items = [
    ...bills.map((b) => ({
      kind: 'bill', id: b._id, number: b.number, supplierInvoiceNo: b.supplierInvoiceNo || '', supplierId: b.supplierId, supplierName: b.supplier?.name || '',
      billDate: b.billDate, dueDate: b.dueDate || b.billDate, duePaise: (b.payablePaise || 0) - (b.debitedPaise || 0) - (b.paidPaise || 0),
    })),
    ...openings.map((s) => ({ kind: 'opening', id: s._id, number: '', supplierInvoiceNo: '', supplierId: s._id, supplierName: s.name, billDate: s.createdAt, dueDate: s.createdAt, duePaise: s.openingDuePaise })),
  ].filter((item) => item.duePaise > 0);
  const buckets = Object.fromEntries(AGE_BUCKETS.map(([name]) => [name, { count: 0, duePaise: 0 }]));
  const bySupplier = new Map();
  let duePaise = 0;
  let overduePaise = 0;
  for (const item of items) {
    const late = Math.round((todayStart - indiaStart(dayOf(item.dueDate)).getTime()) / DAY_MS);
    item.daysLate = Math.max(late, 0);
    const [name] = AGE_BUCKETS.find(([, upTo]) => late <= upTo);
    buckets[name].count += 1;
    buckets[name].duePaise += item.duePaise;
    duePaise += item.duePaise;
    if (late > 0) overduePaise += item.duePaise;
    const key = String(item.supplierId);
    const entry = bySupplier.get(key) || { id: item.supplierId, name: item.supplierName, bills: 0, duePaise: 0, overduePaise: 0, oldestDueDate: item.dueDate };
    entry.bills += item.kind === 'bill' ? 1 : 0;
    entry.duePaise += item.duePaise;
    if (late > 0) entry.overduePaise += item.duePaise;
    if (new Date(item.dueDate) < new Date(entry.oldestDueDate)) entry.oldestDueDate = item.dueDate;
    bySupplier.set(key, entry);
  }
  const weekEnd = todayStart + 8 * DAY_MS;
  return {
    at: now.toISOString(),
    count: items.length,
    duePaise,
    overduePaise,
    creditPaise: credit[0]?.creditPaise || 0,
    buckets,
    dueSoon: items.filter((i) => new Date(i.dueDate).getTime() >= todayStart && new Date(i.dueDate).getTime() < weekEnd).sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate)).slice(0, 10),
    overdue: items.filter((i) => i.daysLate > 0).sort((a, b) => b.daysLate - a.daysLate).slice(0, 10),
    suppliers: [...bySupplier.values()].sort((a, b) => b.duePaise - a.duePaise).slice(0, 50),
  };
}

// GET /erp/payables
const payables = (req) => payablesOf(oid(orgOf(req)));

module.exports = {
  EPSILON, q3, DAY_MS, oid, orgOf, by, creator, plain, escapeRegex, transaction,
  today, indiaStart, dayToDate, dayOf, documentDate, stockMoment, rangeOf,
  PREFIX, numberFor, supplyOf, factorOf, productsFor, lineOf, price, serializeLine, godownOf, context, products,
  serializeSupplier, snapshotOf, supplierOf, createSupplier, updateSupplier, listSuppliers, getSupplier,
  settle, ledger, payablesOf, payables, MODE_LABEL,
};
