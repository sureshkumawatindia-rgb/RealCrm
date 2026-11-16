const mongoose = require('mongoose');
const PriceList = require('../models/PriceList');
const Product = require('../models/Product');
const Contact = require('../models/Contact');
const Lead = require('../models/Lead');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Price lists (D159; docs/ERP.md section 6): wholesale, dealer, retail … A product is
// at its selling price less the list's discount, unless the list names its own rate for it. A
// customer on a list gets its prices on quotations, delivery challans and the counter bill; the
// default list is the counter's (a walk-in customer). Prices are before GST, in paise.

const orgOf = (req) => req.tenant.organizationId;
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MAX_ITEMS = 5000;

// A product's price on a list (its selling price when there is no list).
function rateFor(list, product) {
  const base = Math.max(Math.round(product?.pricePaise || 0), 0);
  if (!list) return base;
  const own = (list.items || []).find((item) => String(item.productId) === String(product._id || product.id));
  if (own) return own.pricePaise;
  return Math.round((base * (100 - (list.discountPct || 0))) / 100);
}

function serialize(list, extra = {}) {
  return {
    id: list._id, name: list.name, discountPct: list.discountPct || 0, isDefault: Boolean(list.isDefault), active: list.active !== false,
    notes: list.notes || '', items: (list.items || []).length, createdAt: list.createdAt, ...extra,
  };
}

async function listOf(req, id, session = null) {
  const list = mongoose.isValidObjectId(id) ? await PriceList.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!list) throw httpError(404, 'NOT_FOUND', 'Price list not found');
  return list;
}

async function assertName(req, name, exceptId) {
  const same = await PriceList.findOne({ organizationId: orgOf(req), active: true, name: new RegExp(`^${escapeRegex(name.trim())}$`, 'i'), ...(exceptId && { _id: { $ne: exceptId } }) }).select('name').lean();
  if (same) throw httpError(409, 'PRICE_LIST_EXISTS', `There is already a price list called ${same.name}.`, [{ field: 'name', message: String(same._id) }]);
}

// One default list per company: making this one the default takes it from the other.
async function makeDefault(req, list, session) {
  await PriceList.updateMany({ organizationId: orgOf(req), isDefault: true, _id: { $ne: list._id } }, { $set: { isDefault: false } }, { session });
  list.isDefault = true;
}

// GET /erp/price-lists
async function list(req) {
  const lists = await PriceList.find({ organizationId: orgOf(req) }).sort({ active: -1, isDefault: -1, name: 1 }).lean();
  const counts = await Contact.aggregate([
    { $match: { organizationId: new mongoose.Types.ObjectId(String(orgOf(req))), deletedAt: null, priceListId: { $in: lists.map((l) => l._id) } } },
    { $group: { _id: '$priceListId', customers: { $sum: 1 } } },
  ]);
  const customers = new Map(counts.map((c) => [String(c._id), c.customers]));
  return lists.map((l) => serialize(l, { customers: customers.get(String(l._id)) || 0 }));
}

// POST /erp/price-lists
async function create(req, { name, discountPct = 0, notes = '', isDefault = false }) {
  await assertName(req, name);
  let made;
  await mongoose.connection.transaction(async (session) => {
    [made] = await PriceList.create([{ organizationId: orgOf(req), name: name.trim(), discountPct, notes, createdById: req.user?._id }], { session });
    if (isDefault) {
      await makeDefault(req, made, session);
      await made.save({ session });
    }
  });
  await audit(req, { action: 'price_list.created', entityType: 'PriceList', entityId: made._id, changes: { name: made.name, discountPct } });
  return serialize(made, { customers: 0 });
}

// PATCH /erp/price-lists/:id — name, discount, note, default, archived or back.
async function update(req, id, body) {
  const found = await listOf(req, id);
  if (body.name !== undefined || (body.active === true && !found.active)) await assertName(req, body.name ?? found.name, found._id);
  await mongoose.connection.transaction(async (session) => {
    const fresh = await listOf(req, id, session);
    for (const key of ['name', 'discountPct', 'notes']) if (body[key] !== undefined) fresh[key] = typeof body[key] === 'string' ? body[key].trim() : body[key];
    if (body.active !== undefined) fresh.active = body.active;
    if (body.active === false) fresh.isDefault = false;
    if (body.isDefault === true && fresh.active) await makeDefault(req, fresh, session);
    if (body.isDefault === false) fresh.isDefault = false;
    await fresh.save({ session });
  });
  await audit(req, { action: 'price_list.updated', entityType: 'PriceList', entityId: found._id, changes: Object.keys(body) });
  return get(req, found._id);
}

// GET /erp/price-lists/:id — with its own rates (each product's selling price beside it) and customers.
async function get(req, id) {
  const found = await listOf(req, id);
  const [products, contacts] = await Promise.all([
    Product.find({ organizationId: orgOf(req), _id: { $in: found.items.map((i) => i.productId) } }).select('name sku unit pricePaise').lean(),
    Contact.find({ organizationId: orgOf(req), deletedAt: null, priceListId: found._id }).sort({ name: 1 }).limit(500).select('name company phone city').lean(),
  ]);
  const byId = new Map(products.map((p) => [String(p._id), p]));
  return serialize(found, {
    rates: found.items.map((item) => {
      const p = byId.get(String(item.productId));
      return { productId: item.productId, name: p?.name || '', sku: p?.sku || '', unit: p?.unit || '', sellingPricePaise: p?.pricePaise || 0, pricePaise: item.pricePaise };
    }).sort((a, b) => a.name.localeCompare(b.name)),
    customers: contacts.map((c) => ({ id: c._id, name: c.name, company: c.company || '', phone: c.phone || '', city: c.city || '' })),
  });
}

// POST /erp/price-lists/:id/items { productId, pricePaise } — the list's own rate for a product
// (pricePaise null: back to the selling price less the list's discount).
async function setItem(req, id, { productId, pricePaise }) {
  const found = await listOf(req, id);
  const product = mongoose.isValidObjectId(productId) ? await Product.findOne({ _id: productId, organizationId: orgOf(req), deletedAt: null }).select('name').lean() : null;
  if (!product) throw httpError(404, 'NOT_FOUND', 'Product not found');
  const items = found.items.filter((item) => String(item.productId) !== String(productId));
  if (pricePaise !== null && pricePaise !== undefined) items.push({ productId, pricePaise });
  if (items.length > MAX_ITEMS) throw httpError(422, 'TOO_MANY_RATES', `A price list holds at most ${MAX_ITEMS} rates of its own.`);
  found.items = items;
  await found.save();
  await audit(req, { action: 'price_list.rate', entityType: 'PriceList', entityId: found._id, changes: { productId, pricePaise } });
  return get(req, found._id);
}

// POST /erp/price-lists/:id/customers { contactId, on } — a customer onto this list (off any other), or off it.
async function setCustomer(req, id, { contactId, on }) {
  const found = await listOf(req, id);
  const contact = mongoose.isValidObjectId(contactId) ? await Contact.findOne({ _id: contactId, organizationId: orgOf(req), deletedAt: null }) : null;
  if (!contact) throw httpError(404, 'NOT_FOUND', 'Contact not found');
  if (on) contact.priceListId = found._id;
  else if (String(contact.priceListId) === String(found._id)) contact.priceListId = undefined;
  await contact.save();
  await audit(req, { action: on ? 'price_list.customer_added' : 'price_list.customer_removed', entityType: 'Contact', entityId: contact._id, changes: { priceListId: String(found._id) } });
  return get(req, found._id);
}

// The list a customer buys on (theirs, else none); a lead's through its contact.
async function forCustomer(organizationId, { contactId, leadId } = {}) {
  let id = contactId;
  if (!id && leadId && mongoose.isValidObjectId(leadId)) id = (await Lead.findOne({ _id: leadId, organizationId }).select('contactId').lean())?.contactId;
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const contact = await Contact.findOne({ _id: id, organizationId, deletedAt: null }).select('priceListId').lean();
  if (!contact?.priceListId) return null;
  return PriceList.findOne({ _id: contact.priceListId, organizationId, active: true }).lean();
}

const defaultList = (organizationId) => PriceList.findOne({ organizationId, isDefault: true, active: true }).lean();

// GET /erp/price-lists/for?contactId|leadId — the customer's list for the quotation editor: its
// discount and its own rates ({ productId: paise }); null when they have none.
async function forRequest(req, query) {
  const found = await forCustomer(orgOf(req), query);
  if (!found) return { priceList: null };
  return {
    priceList: {
      id: found._id, name: found.name, discountPct: found.discountPct || 0,
      prices: Object.fromEntries((found.items || []).map((item) => [String(item.productId), item.pricePaise])),
    },
  };
}

module.exports = { rateFor, list, create, update, get, setItem, setCustomer, forCustomer, forRequest, defaultList, listOf };
