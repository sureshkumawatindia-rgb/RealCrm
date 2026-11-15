const mongoose = require('mongoose');
const Godown = require('../models/Godown');
const Product = require('../models/Product');
const StockMove = require('../models/StockMove');
const StockBalance = require('../models/StockBalance');
const StockSerial = require('../models/StockSerial');
const inventory = require('./inventoryService');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { indiaDate } = require('../utils/dates');

// agreem360 ERP → Stock (D157; docs/ERP.md): godowns, the entries people make (opening stock, stock
// in and out, moving between godowns, a stock count, undo), a product's stock settings, and the
// lists and reports. The ledger itself is services/inventoryService.js.

const { EPSILON, q3 } = inventory;
const DAY_MS = 24 * 60 * 60 * 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const orgOf = (req) => req.tenant.organizationId;
const by = (req) => ({ memberId: req.member?._id, name: req.user?.name || req.user?.email || '' });
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indiaStart = (day) => new Date(`${day}T00:00:00+05:30`);
const MANUAL_REFS = ['opening', 'adjustment', 'transfer', 'count'];

const statusOf = (p) => {
  if (typeof p.stockQty !== 'number') return 'untracked';
  if (p.stockQty <= EPSILON) return 'out';
  if (p.reorderLevel > 0 && p.stockQty <= p.reorderLevel) return 'low';
  return 'ok';
};
const avgOf = (p) => inventory.averageCost(p);

function serializeMove(move, products = new Map(), godowns = new Map()) {
  const product = products.get(String(move.productId));
  const godown = godowns.get(String(move.godownId));
  return {
    id: move._id, at: move.at, kind: move.kind, quantity: move.quantity, unitCostPaise: move.unitCostPaise, valuePaise: move.valuePaise,
    batchNo: move.batchNo || '', expiry: move.expiry || null, serials: move.serials || [], entered: move.entered?.unit ? move.entered : null,
    ref: { kind: move.ref?.kind || '', id: move.ref?.id || null, number: move.ref?.number || '' }, reason: move.reason || '', note: move.note || '',
    byName: move.byName || '', reverses: move.reverses || null, reversedBy: move.reversedBy || null,
    product: product ? { id: product._id, name: product.name, unit: product.unit || '', sku: product.sku || '' } : { id: move.productId, name: '', unit: '' },
    godown: godown ? { id: godown._id, name: godown.name } : { id: move.godownId, name: '' },
  };
}

async function namesFor(organizationId, moves) {
  const [products, godowns] = await Promise.all([
    Product.find({ organizationId, _id: { $in: [...new Set(moves.map((m) => String(m.productId)))] } }).select('name unit sku').lean(),
    Godown.find({ organizationId }).select('name').lean(),
  ]);
  return [new Map(products.map((p) => [String(p._id), p])), new Map(godowns.map((g) => [String(g._id), g]))];
}

async function productOf(req, id) {
  const product = mongoose.isValidObjectId(id) ? await Product.findOne({ _id: id, organizationId: orgOf(req), deletedAt: null }) : null;
  if (!product) throw httpError(404, 'NOT_FOUND', 'Product not found');
  return product;
}
async function godownOf(req, id) {
  if (!id) return inventory.defaultGodown(orgOf(req));
  const godown = mongoose.isValidObjectId(id) ? await Godown.findOne({ _id: id, organizationId: orgOf(req) }) : null;
  if (!godown) throw httpError(404, 'GODOWN_NOT_FOUND', 'Godown not found');
  return godown;
}

// --- godowns -----------------------------------------------------------------------------------

// The value of what is in each godown: its quantity of each product at that product's average.
async function godownValues(organizationId) {
  const rows = await StockBalance.aggregate([
    { $match: { organizationId: oid(organizationId), quantity: { $gt: EPSILON } } },
    { $group: { _id: { godown: '$godownId', product: '$productId' }, quantity: { $sum: '$quantity' } } },
  ]);
  const products = await Product.find({ _id: { $in: [...new Set(rows.map((r) => String(r._id.product)))] } }).select('stockQty stockValuePaise purchasePricePaise category').lean();
  const avg = new Map(products.map((p) => [String(p._id), avgOf(p)]));
  const category = new Map(products.map((p) => [String(p._id), p.category || '']));
  const byGodown = new Map();
  for (const row of rows) {
    const key = String(row._id.godown);
    const entry = byGodown.get(key) || { products: 0, valuePaise: 0, byCategory: new Map() };
    const value = row.quantity * (avg.get(String(row._id.product)) || 0);
    entry.products += 1;
    entry.valuePaise += value;
    const cat = category.get(String(row._id.product));
    entry.byCategory.set(cat, (entry.byCategory.get(cat) || 0) + value);
    byGodown.set(key, entry);
  }
  return byGodown;
}

async function listGodowns(req) {
  await inventory.ensureInventory(orgOf(req));
  const [godowns, values] = await Promise.all([
    Godown.find({ organizationId: orgOf(req) }).sort({ active: -1, isDefault: -1, name: 1 }).lean(),
    godownValues(orgOf(req)),
  ]);
  return godowns.map((g) => ({
    id: g._id, name: g.name, code: g.code || '', address: g.address || '', isDefault: Boolean(g.isDefault), active: g.active !== false,
    products: values.get(String(g._id))?.products || 0, valuePaise: Math.round(values.get(String(g._id))?.valuePaise || 0),
  }));
}

async function nameTaken(req, name, exceptId) {
  return Godown.exists({ organizationId: orgOf(req), active: true, name: new RegExp(`^${escapeRegex(name.trim())}$`, 'i'), ...(exceptId && { _id: { $ne: exceptId } }) });
}

async function createGodown(req, { name, code = '', address = '' }) {
  await inventory.ensureInventory(orgOf(req));
  if (await nameTaken(req, name)) throw httpError(409, 'GODOWN_EXISTS', `There is already a godown called ${name}.`);
  const godown = await Godown.create({ organizationId: orgOf(req), name, code, address });
  await audit(req, { action: 'godown.created', entityType: 'Godown', entityId: godown._id, changes: { name } });
  return (await listGodowns(req)).find((g) => String(g.id) === String(godown._id));
}

async function updateGodown(req, id, body) {
  const godown = await godownOf(req, id);
  if (body.name !== undefined && await nameTaken(req, body.name, godown._id)) throw httpError(409, 'GODOWN_EXISTS', `There is already a godown called ${body.name}.`);
  for (const key of ['name', 'code', 'address']) if (body[key] !== undefined) godown[key] = body[key];
  if (body.active === true) godown.active = true;
  if (body.isDefault === true && !godown.isDefault) {
    if (!godown.active) throw httpError(409, 'GODOWN_ARCHIVED', 'An archived godown cannot be the default.');
    await mongoose.connection.transaction(async (session) => {
      await Godown.updateMany({ organizationId: orgOf(req), isDefault: true }, { $set: { isDefault: false } }, { session });
      godown.isDefault = true;
      await godown.save({ session });
    });
  } else {
    await godown.save();
  }
  await audit(req, { action: 'godown.updated', entityType: 'Godown', entityId: godown._id, changes: body });
  return (await listGodowns(req)).find((g) => String(g.id) === String(godown._id));
}

// Archived only when it holds nothing and is not the default; its history stays.
async function archiveGodown(req, id) {
  const godown = await godownOf(req, id);
  if (godown.isDefault) throw httpError(409, 'DEFAULT_GODOWN', 'Make another godown the default first.');
  if (await StockBalance.exists({ organizationId: orgOf(req), godownId: godown._id, quantity: { $gt: EPSILON } })) {
    throw httpError(409, 'GODOWN_NOT_EMPTY', `${godown.name} still has stock: move it to another godown first.`);
  }
  godown.active = false;
  await godown.save();
  await audit(req, { action: 'godown.archived', entityType: 'Godown', entityId: godown._id });
  return (await listGodowns(req)).find((g) => String(g.id) === String(godown._id));
}

// --- a product's stock ---------------------------------------------------------------------------

async function item(req, productId) {
  await inventory.ensureInventory(orgOf(req));
  const product = await productOf(req, productId);
  const organizationId = orgOf(req);
  const [balances, serialCount, serials, moves, godowns] = await Promise.all([
    StockBalance.find({ organizationId, productId: product._id, quantity: { $gt: EPSILON } }).lean(),
    StockSerial.countDocuments({ organizationId, productId: product._id, status: 'in' }),
    StockSerial.find({ organizationId, productId: product._id, status: 'in' }).sort({ createdAt: 1 }).limit(200).select('serial godownId').lean(),
    StockMove.find({ organizationId, productId: product._id }).sort({ at: -1, _id: -1 }).limit(50).lean(),
    Godown.find({ organizationId }).select('name active isDefault').lean(),
  ]);
  const godownName = new Map(godowns.map((g) => [String(g._id), g.name]));
  const avg = avgOf(product);
  return {
    product: {
      id: product._id, name: product.name, sku: product.sku || '', barcode: product.barcode || '', category: product.category || '', unit: product.unit || '',
      pricePaise: product.pricePaise || 0, purchasePricePaise: product.purchasePricePaise ?? null, tracking: product.tracking || 'none', units: product.units || [],
      reorderLevel: product.reorderLevel ?? null, reorderQty: product.reorderQty ?? null,
      quantity: typeof product.stockQty === 'number' ? product.stockQty : null, avgCostPaise: Math.round(avg), valuePaise: Math.round(product.stockValuePaise || 0),
      status: statusOf(product),
    },
    balances: balances
      .map((b) => ({ godown: { id: b.godownId, name: godownName.get(String(b.godownId)) || '' }, batchNo: b.batchNo || '', expiry: b.expiry || null, quantity: q3(b.quantity) }))
      .sort((a, b) => a.godown.name.localeCompare(b.godown.name) || (a.expiry ? new Date(a.expiry) : Infinity) - (b.expiry ? new Date(b.expiry) : Infinity)),
    serials: { count: serialCount, items: serials.map((s) => ({ serial: s.serial, godown: godownName.get(String(s.godownId)) || '' })) },
    moves: moves.map((m) => serializeMove(m, new Map([[String(product._id), product]]), new Map(godowns.map((g) => [String(g._id), g])))),
  };
}

// PATCH /erp/stock/:productId — the usual buying rate, reorder level and quantity, batches or
// serial numbers (only while none is in stock), other units, the barcode.
async function updateSettings(req, productId, body) {
  const product = await productOf(req, productId);
  const tracking = product.tracking || 'none';
  if (body.tracking !== undefined && body.tracking !== tracking && (product.stockQty || 0) > EPSILON) {
    throw httpError(409, 'TRACKING_WITH_STOCK', 'Change how stock is kept while none of it is in stock.');
  }
  if (body.barcode) {
    const taken = await Product.exists({ organizationId: orgOf(req), barcode: body.barcode, deletedAt: null, _id: { $ne: product._id } });
    if (taken) throw httpError(409, 'BARCODE_TAKEN', 'Another product already has this barcode.');
  }
  if (body.units) {
    const names = body.units.map((u) => u.name.toLowerCase());
    if (new Set(names).size !== names.length || names.includes(String(product.unit || '').toLowerCase())) {
      throw httpError(422, 'UNITS_INVALID', 'Each other unit needs its own name, not the product\'s own unit.');
    }
  }
  for (const key of ['purchasePricePaise', 'reorderLevel', 'reorderQty', 'tracking', 'units', 'barcode']) {
    if (body[key] !== undefined) product.set(key, body[key] === null ? undefined : body[key]);
  }
  // Stock that came in with no cost (a quantity before ERP, or before its buying rate was known) is
  // valued at the buying rate given now, with a ledger line of value only (kind revalue).
  if (body.purchasePricePaise > 0 && (product.stockQty || 0) > EPSILON && !(product.stockValuePaise > 0)) {
    const valuePaise = Math.round(product.stockQty * body.purchasePricePaise);
    const godown = await inventory.defaultGodown(orgOf(req));
    await StockMove.create({
      organizationId: orgOf(req), productId: product._id, godownId: godown._id, kind: 'revalue', quantity: 0, unitCostPaise: body.purchasePricePaise, valuePaise,
      at: new Date(), ref: { kind: 'revalue' }, note: 'Cost given to stock that had none', byMemberId: req.member?._id, byName: by(req).name,
    });
    product.stockValuePaise = valuePaise;
  }
  await product.save();
  await audit(req, { action: 'product.stock_settings', entityType: 'Product', entityId: product._id, changes: body });
  if (body.reorderLevel !== undefined) await inventory.checkLowStock(orgOf(req), [product._id]);
  return item(req, product._id);
}

// --- entries -------------------------------------------------------------------------------------

const entered = (product, quantity, unit) => (unit && unit !== product.unit ? { quantity, unit } : undefined);

async function finish(req, action, moves, extra = {}) {
  await audit(req, { action, entityType: 'StockMove', entityId: moves[0]?._id, changes: { lines: moves.length, ...extra } });
  await inventory.checkLowStock(orgOf(req), moves.map((m) => m.productId));
  const [products, godowns] = await namesFor(orgOf(req), moves);
  return { moves: moves.map((m) => serializeMove(m, products, godowns)) };
}

// POST /erp/stock/opening — stock a company already has (its cost per unit, its batch or pieces).
async function opening(req, body) {
  await inventory.ensureInventory(orgOf(req));
  const product = await productOf(req, body.productId);
  const godown = await godownOf(req, body.godownId);
  const quantity = inventory.toBaseQuantity(product, body.quantity, body.unit);
  if (quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter a quantity above zero.');
  const moves = await inventory.post(orgOf(req), [{
    productId: product._id, godownId: godown._id, quantity, kind: 'opening', unitCostPaise: body.unitCostPaise ?? undefined,
    batchNo: body.batchNo, expiry: body.expiry, serials: body.serials, entered: entered(product, body.quantity, body.unit),
  }], { by: by(req), ref: { kind: 'opening' }, group: new mongoose.Types.ObjectId(), at: body.at, note: body.note });
  return finish(req, 'stock.opening', moves, { product: String(product._id) });
}

// POST /erp/stock/adjust — stock in or out by hand, with the reason.
async function adjust(req, body) {
  await inventory.ensureInventory(orgOf(req));
  const product = await productOf(req, body.productId);
  const godown = await godownOf(req, body.godownId);
  const quantity = inventory.toBaseQuantity(product, body.quantity, body.unit);
  if (quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter a quantity above zero.');
  const into = body.direction === 'in';
  const moves = await inventory.post(orgOf(req), [{
    productId: product._id, godownId: godown._id, quantity: into ? quantity : -quantity, kind: into ? 'adjust_in' : 'adjust_out', reason: body.reason,
    unitCostPaise: into ? body.unitCostPaise ?? undefined : undefined, batchNo: body.batchNo, expiry: body.expiry, serials: body.serials,
    entered: entered(product, body.quantity, body.unit),
  }], { by: by(req), ref: { kind: 'adjustment' }, group: new mongoose.Types.ObjectId(), at: body.at, note: body.note });
  return finish(req, into ? 'stock.adjusted_in' : 'stock.adjusted_out', moves, { product: String(product._id), reason: body.reason });
}

// POST /erp/stock/transfer — from one godown to another: what leaves (its batches and pieces) arrives.
async function transfer(req, body) {
  await inventory.ensureInventory(orgOf(req));
  const from = await godownOf(req, body.fromGodownId);
  const to = await godownOf(req, body.toGodownId);
  if (String(from._id) === String(to._id)) throw httpError(422, 'SAME_GODOWN', 'Choose two different godowns.');
  if (!to.active) throw httpError(409, 'GODOWN_ARCHIVED', `${to.name} is archived.`);
  const group = new mongoose.Types.ObjectId();
  const ctx = { by: by(req), ref: { kind: 'transfer', id: group }, group, at: body.at, note: body.note };
  let moves = [];
  await mongoose.connection.transaction(async (session) => {
    moves = [];
    for (const line of body.lines) {
      const product = await productOf(req, line.productId);
      const quantity = inventory.toBaseQuantity(product, line.quantity, line.unit);
      if (quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter a quantity above zero.');
      const outs = await inventory.post(orgOf(req), [{
        productId: product._id, godownId: from._id, quantity: -quantity, kind: 'transfer_out', batchNo: line.batchNo, serials: line.serials,
        entered: entered(product, line.quantity, line.unit),
      }], { ...ctx, session });
      const ins = await inventory.post(orgOf(req), outs.map((out) => ({
        productId: product._id, godownId: to._id, quantity: -out.quantity, kind: 'transfer_in', unitCostPaise: out.unitCostPaise,
        batchNo: out.batchNo, expiry: out.expiry, serials: out.serials, loose: true,
      })), { ...ctx, session });
      moves.push(...outs, ...ins);
    }
  });
  return finish(req, 'stock.transferred', moves, { from: String(from._id), to: String(to._id) });
}

// POST /erp/stock/count — what was counted in a godown; the differences become count adjustments.
async function count(req, body) {
  await inventory.ensureInventory(orgOf(req));
  const godown = await godownOf(req, body.godownId);
  const lines = [];
  for (const line of body.lines) {
    const product = await productOf(req, line.productId);
    const tracking = product.tracking || 'none';
    if (tracking === 'serial') throw httpError(422, 'COUNT_SERIALS', `${product.name} keeps serial numbers: use stock in or out with the pieces.`);
    const batchNo = tracking === 'batch' ? String(line.batchNo || '').trim() : '';
    if (tracking === 'batch' && !batchNo) throw httpError(422, 'BATCH_REQUIRED', `${product.name} keeps batches: count each batch.`);
    const counted = inventory.toBaseQuantity(product, line.counted, line.unit);
    if (counted < 0) throw httpError(422, 'QUANTITY_REQUIRED', 'A count cannot be below zero.');
    const balance = await StockBalance.findOne({ organizationId: orgOf(req), productId: product._id, godownId: godown._id, batchNo }).lean();
    const diff = q3(counted - (balance?.quantity || 0));
    if (Math.abs(diff) <= EPSILON) continue;
    lines.push({ productId: product._id, godownId: godown._id, quantity: diff, kind: diff > 0 ? 'adjust_in' : 'adjust_out', reason: 'count', batchNo, expiry: line.expiry });
  }
  const group = new mongoose.Types.ObjectId();
  const moves = await inventory.post(orgOf(req), lines, { by: by(req), ref: { kind: 'count', id: group }, group, at: body.at, note: body.note });
  const result = await finish(req, 'stock.counted', moves, { godown: String(godown._id), counted: body.lines.length });
  return { ...result, counted: body.lines.length, changed: moves.length };
}

// POST /erp/stock/moves/:id/undo — a person's entry undone (all its lines): reversing lines.
async function undo(req, moveId) {
  const move = mongoose.isValidObjectId(moveId) ? await StockMove.findOne({ _id: moveId, organizationId: orgOf(req) }) : null;
  if (!move) throw httpError(404, 'NOT_FOUND', 'Stock entry not found');
  if (move.reverses) throw httpError(409, 'IS_UNDO', 'This line is itself an undo.');
  if (move.reversedBy) throw httpError(409, 'ALREADY_UNDONE', 'This entry was undone already.');
  if (!MANUAL_REFS.includes(move.ref?.kind)) throw httpError(409, 'NOT_MANUAL', 'Stock that came from an order or a purchase is undone there.');
  const lines = move.group ? await StockMove.find({ organizationId: orgOf(req), group: move.group, reverses: null, reversedBy: null }) : [move];
  let made = [];
  await mongoose.connection.transaction(async (session) => {
    made = await inventory.reverse(orgOf(req), lines, { by: by(req), ref: { kind: move.ref.kind, id: move.ref.id }, group: new mongoose.Types.ObjectId(), note: 'Undo' }, session);
  });
  return finish(req, 'stock.undone', made, { of: String(move._id) });
}

// --- lists ----------------------------------------------------------------------------------------

// GET /erp/stock — the products and their stock (by godown), with the company's totals.
async function summary(req, { q = '', godownId, status = 'tracked', page = 1, limit = 50, ids } = {}) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const base = { organizationId, deletedAt: null, active: { $ne: false } };
  const filter = { ...base };
  if (status !== 'all') filter.stockQty = { $type: 'number' };
  if (status === 'out') filter.stockQty = { $type: 'number', $lte: EPSILON };
  if (status === 'in') filter.stockQty = { $type: 'number', $gt: EPSILON };
  if (status === 'low') filter.$expr = { $and: [{ $gt: ['$reorderLevel', 0] }, { $lte: ['$stockQty', '$reorderLevel'] }] };
  if (q) {
    const pattern = new RegExp(escapeRegex(q.trim()), 'i');
    filter.$or = [{ name: pattern }, { sku: pattern }, { barcode: pattern }, { category: pattern }];
  }
  if (ids) filter._id = { $in: ids.split(',').map(oid) };
  let godown = null;
  if (godownId) {
    godown = await godownOf(req, godownId);
    filter._id = { $in: await StockBalance.distinct('productId', { organizationId, godownId: godown._id, quantity: { $gt: EPSILON } }) };
  }
  const now = new Date();
  const [total, products, totals, expiring, godowns] = await Promise.all([
    Product.countDocuments(filter),
    Product.find(filter).sort({ name: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    Product.aggregate([
      { $match: { ...base, stockQty: { $type: 'number' } } },
      { $group: {
        _id: null,
        tracked: { $sum: 1 },
        valuePaise: { $sum: { $ifNull: ['$stockValuePaise', 0] } },
        out: { $sum: { $cond: [{ $lte: ['$stockQty', EPSILON] }, 1, 0] } },
        low: { $sum: { $cond: [{ $and: [{ $gt: ['$reorderLevel', 0] }, { $lte: ['$stockQty', '$reorderLevel'] }] }, 1, 0] } },
        noCost: { $sum: { $cond: [{ $and: [{ $gt: ['$stockQty', EPSILON] }, { $lte: [{ $ifNull: ['$stockValuePaise', 0] }, 0] }] }, 1, 0] } },
      } },
    ]),
    StockBalance.distinct('productId', { organizationId, quantity: { $gt: EPSILON }, expiry: { $lte: new Date(now.getTime() + 30 * DAY_MS) } }),
    Godown.find({ organizationId }).sort({ active: -1, isDefault: -1, name: 1 }).select('name code isDefault active').lean(),
  ]);
  const balances = await StockBalance.aggregate([
    { $match: { organizationId: oid(organizationId), productId: { $in: products.map((p) => p._id) }, quantity: { $gt: EPSILON } } },
    { $group: { _id: { product: '$productId', godown: '$godownId' }, quantity: { $sum: '$quantity' } } },
  ]);
  const t = totals[0] || {};
  return {
    items: products.map((p) => {
      const perGodown = balances.filter((b) => String(b._id.product) === String(p._id)).map((b) => ({ godownId: b._id.godown, quantity: q3(b.quantity) }));
      const here = godown ? q3(perGodown.find((b) => String(b.godownId) === String(godown._id))?.quantity || 0) : null;
      const avg = avgOf(p);
      return {
        id: p._id, name: p.name, sku: p.sku || '', barcode: p.barcode || '', category: p.category || '', unit: p.unit || '', tracking: p.tracking || 'none',
        units: p.units || [], quantity: typeof p.stockQty === 'number' ? q3(p.stockQty) : null, godownQuantity: here,
        avgCostPaise: Math.round(avg), valuePaise: Math.round(godown ? (here || 0) * avg : p.stockValuePaise || 0),
        purchasePricePaise: p.purchasePricePaise ?? null, pricePaise: p.pricePaise || 0, gstRatePct: p.gstRatePct || 0, reorderLevel: p.reorderLevel ?? null, reorderQty: p.reorderQty ?? null,
        status: statusOf(p), perGodown,
      };
    }),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
    totals: { tracked: t.tracked || 0, valuePaise: Math.round(t.valuePaise || 0), out: t.out || 0, low: t.low || 0, noCost: t.noCost || 0, expiring30: expiring.length },
    godowns: godowns.map((g) => ({ id: g._id, name: g.name, code: g.code || '', isDefault: Boolean(g.isDefault), active: g.active !== false })),
  };
}

function movesFilter(req, { productId, godownId, kind, from, to }) {
  const filter = { organizationId: orgOf(req) };
  if (productId) filter.productId = productId;
  if (godownId) filter.godownId = godownId;
  if (kind) filter.kind = kind;
  if (from || to) filter.at = { ...(from && { $gte: indiaStart(from) }), ...(to && { $lt: new Date(indiaStart(to).getTime() + DAY_MS) }) };
  return filter;
}

// GET /erp/stock/moves — the ledger, newest first.
async function moves(req, query = {}) {
  const { page = 1, limit = 50 } = query;
  const filter = movesFilter(req, query);
  const [total, items] = await Promise.all([
    StockMove.countDocuments(filter),
    StockMove.find(filter).sort({ at: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
  ]);
  const [products, godowns] = await namesFor(orgOf(req), items);
  return { items: items.map((m) => serializeMove(m, products, godowns)), pagination: { page, limit, total, hasNextPage: page * limit < total } };
}

const csvCell = (value) => {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const rupees = (paise) => (Number(paise || 0) / 100).toFixed(2);
const dayOf = (date) => (date ? indiaDate(0, new Date(date)) : '');

// GET /erp/stock/moves.csv — the same lines for a spreadsheet (at most 10,000).
async function movesCsv(req, query = {}) {
  const items = await StockMove.find(movesFilter(req, query)).sort({ at: 1, _id: 1 }).limit(10000).lean();
  const [products, godowns] = await namesFor(orgOf(req), items);
  const rows = [['Date', 'Product', 'SKU', 'Godown', 'Kind', 'Quantity', 'Unit', 'Batch', 'Expiry', 'Serial numbers', 'Unit cost (Rs)', 'Value (Rs)', 'Reference', 'Reason', 'Note', 'By']];
  for (const m of items.map((x) => serializeMove(x, products, godowns))) {
    rows.push([dayOf(m.at), m.product.name, m.product.sku, m.godown.name, m.kind, m.quantity, m.product.unit, m.batchNo, dayOf(m.expiry), m.serials.join(' '), rupees(m.unitCostPaise), rupees(m.valuePaise), [m.ref.kind, m.ref.number].filter(Boolean).join(' '), m.reason, m.note, m.byName]);
  }
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// --- reports --------------------------------------------------------------------------------------

// What the stock is worth, by godown and by category.
async function valuation(req) {
  await inventory.ensureInventory(orgOf(req));
  const [godowns, values] = await Promise.all([Godown.find({ organizationId: orgOf(req) }).select('name active').lean(), godownValues(orgOf(req))]);
  const categories = new Map();
  for (const entry of values.values()) for (const [cat, value] of entry.byCategory) categories.set(cat, (categories.get(cat) || 0) + value);
  const byGodown = godowns.map((g) => ({ id: g._id, name: g.name, active: g.active !== false, products: values.get(String(g._id))?.products || 0, valuePaise: Math.round(values.get(String(g._id))?.valuePaise || 0) }))
    .filter((g) => g.active || g.valuePaise).sort((a, b) => b.valuePaise - a.valuePaise);
  return {
    totalPaise: byGodown.reduce((sum, g) => sum + g.valuePaise, 0),
    byGodown,
    byCategory: [...categories].map(([category, value]) => ({ category, valuePaise: Math.round(value) })).sort((a, b) => b.valuePaise - a.valuePaise),
  };
}

const AGE_BUCKETS = [['0-30', 30], ['31-60', 60], ['61-90', 90], ['91-180', 180], ['180+', Infinity]];
// How old the stock is: the oldest stock is taken to go out first (FIFO) over the whole company,
// so what is left is the latest stock that came in. Moves between godowns do not make stock newer.
async function ageing(req, now = new Date()) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const products = await Product.find({ organizationId, deletedAt: null, stockQty: { $gt: EPSILON } }).select('name unit stockQty stockValuePaise purchasePricePaise').lean();
  const lines = await StockMove.find({ organizationId, productId: { $in: products.map((p) => p._id) }, kind: { $nin: ['transfer_in', 'transfer_out'] } })
    .sort({ productId: 1, at: 1, _id: 1 }).select('productId quantity at').lean();
  const byProduct = new Map();
  for (const line of lines) {
    const key = String(line.productId);
    if (!byProduct.has(key)) byProduct.set(key, []);
    byProduct.get(key).push(line);
  }
  const totals = Object.fromEntries(AGE_BUCKETS.map(([name]) => [name, { quantity: 0, valuePaise: 0 }]));
  const items = products.map((product) => {
    const layers = [];
    for (const line of byProduct.get(String(product._id)) || []) {
      if (line.quantity > 0) layers.push({ at: line.at, quantity: line.quantity });
      else {
        let out = -line.quantity;
        while (out > EPSILON && layers.length) {
          const take = Math.min(layers[0].quantity, out);
          layers[0].quantity -= take;
          out -= take;
          if (layers[0].quantity <= EPSILON) layers.shift();
        }
      }
    }
    const avg = avgOf(product);
    const buckets = Object.fromEntries(AGE_BUCKETS.map(([name]) => [name, 0]));
    let oldestDays = 0;
    for (const layer of layers) {
      const days = Math.max(0, Math.floor((now - new Date(layer.at)) / DAY_MS));
      const [name] = AGE_BUCKETS.find(([, upTo]) => days <= upTo);
      buckets[name] = q3(buckets[name] + layer.quantity);
      totals[name].quantity += layer.quantity;
      totals[name].valuePaise += layer.quantity * avg;
      oldestDays = Math.max(oldestDays, days);
    }
    return { id: product._id, name: product.name, unit: product.unit || '', quantity: q3(product.stockQty), valuePaise: Math.round(product.stockValuePaise || 0), oldestDays, buckets };
  }).sort((a, b) => b.oldestDays - a.oldestDays);
  return { buckets: AGE_BUCKETS.map(([name]) => ({ name, valuePaise: Math.round(totals[name].valuePaise) })), items };
}

// Batches that expire within `days` (or have expired), the first to expire first.
async function expiry(req, { days = 90 } = {}, now = new Date()) {
  const organizationId = orgOf(req);
  const balances = await StockBalance.find({ organizationId, quantity: { $gt: EPSILON }, expiry: { $lte: new Date(now.getTime() + days * DAY_MS) } }).sort({ expiry: 1 }).limit(500).lean();
  const [products, godowns] = await namesFor(organizationId, balances);
  const full = await Product.find({ _id: { $in: balances.map((b) => b.productId) } }).select('stockQty stockValuePaise purchasePricePaise').lean();
  const avg = new Map(full.map((p) => [String(p._id), avgOf(p)]));
  return balances.map((b) => ({
    product: { id: b.productId, name: products.get(String(b.productId))?.name || '', unit: products.get(String(b.productId))?.unit || '' },
    godown: { id: b.godownId, name: godowns.get(String(b.godownId))?.name || '' },
    batchNo: b.batchNo, expiry: b.expiry, quantity: q3(b.quantity), valuePaise: Math.round(b.quantity * (avg.get(String(b.productId)) || 0)),
    daysLeft: Math.ceil((new Date(b.expiry) - now) / DAY_MS),
  }));
}

// Products at or below their reorder level, with how much to order.
async function low(req) {
  const products = await Product.find({ organizationId: orgOf(req), deletedAt: null, active: { $ne: false }, stockQty: { $type: 'number' }, $expr: { $and: [{ $gt: ['$reorderLevel', 0] }, { $lte: ['$stockQty', '$reorderLevel'] }] } })
    .sort({ name: 1 }).limit(500).lean();
  return products.map((p) => ({
    id: p._id, name: p.name, sku: p.sku || '', unit: p.unit || '', quantity: q3(p.stockQty), reorderLevel: p.reorderLevel, reorderQty: p.reorderQty ?? null,
    suggestedQty: q3(p.reorderQty || Math.max(p.reorderLevel * 2 - p.stockQty, p.reorderLevel)), purchasePricePaise: p.purchasePricePaise ?? null,
  }));
}

// GET /erp/stock/lookup?code= — a product by its barcode (or SKU), for a scanner.
async function lookup(req, code) {
  const text = String(code || '').trim();
  if (!text) throw httpError(422, 'CODE_REQUIRED', 'Scan or type a code.');
  const exact = new RegExp(`^${escapeRegex(text)}$`, 'i');
  const product = await Product.findOne({ organizationId: orgOf(req), deletedAt: null, barcode: exact }).lean()
    || await Product.findOne({ organizationId: orgOf(req), deletedAt: null, sku: exact }).lean();
  if (!product) throw httpError(404, 'NOT_FOUND', `No product has the code ${text}.`);
  return { id: product._id, name: product.name, unit: product.unit || '', units: product.units || [], tracking: product.tracking || 'none', quantity: product.stockQty ?? null };
}

module.exports = {
  listGodowns, createGodown, updateGodown, archiveGodown, item, updateSettings, opening, adjust, transfer, count, undo,
  summary, moves, movesCsv, valuation, ageing, expiry, low, lookup,
};
