const mongoose = require('mongoose');
const BillOfMaterials = require('../models/BillOfMaterials');
const ProductionOrder = require('../models/ProductionOrder');
const StockMove = require('../models/StockMove');
const StockBalance = require('../models/StockBalance');
const Product = require('../models/Product');
const Godown = require('../models/Godown');
const inventory = require('./inventoryService');
const purchase = require('./purchaseService');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Manufacturing (Phase 1F of docs/SUITE_10_PHASES_PLAN.md; D162; docs/ERP.md section 8).
//
// Bills of materials: what it takes to make a product — its raw material, the scrap it leaves and
// the other costs of making it — with what that comes to per unit at today's stock costs.
//
// Production orders: plan a quantity from a BOM (the materials it needs), issue the raw material out
// of a godown (stock kind consumption; in parts, or all at once), and finish: what was made comes
// into a godown (production_in) with its scrap; the materials as used — more issued, or what was left
// over back into stock (consumption_return, at the cost it went out at). What was made costs the
// materials used, less the scrap's value, plus the other costs: its cost per unit, kept on the
// order. The stock ledger keeps the value: materials go out at their average cost and what was made
// comes in at its cost, so the stock's value only grows by the other costs (the books' closing stock
// counts them; the money paid for them is in the books as the expense it was). Cancelled: the
// materials come back; a finished order undone takes what was made out of stock again.

const { EPSILON, q3 } = inventory;
const { orgOf, by, creator, plain, escapeRegex, transaction, oid, today, dayToDate, indiaStart, stockMoment, rangeOf } = purchase;
const MAX_DEPTH = 20;
const PRODUCT_FIELDS = 'name sku unit tracking stockQty stockValuePaise purchasePricePaise';
const MATERIAL_KINDS = ['consumption', 'consumption_return'];
const CLOSED = { completed: 'finished', cancelled: 'cancelled' };
const refOf = (order) => ({ kind: 'production', id: order._id, number: order.number });
const unitCostOf = (product) => (product ? Math.round(inventory.averageCost(product)) : 0);
const costOf = (product, quantity) => (product ? Math.round(quantity * inventory.averageCost(product)) : 0);
const sum = (list, field) => list.reduce((total, item) => total + (item[field] || 0), 0);

async function productMap(organizationId, ids, session = null) {
  const wanted = [...new Set(ids.map(String))].filter((id) => mongoose.isValidObjectId(id));
  if (!wanted.length) return new Map();
  const found = await Product.find({ organizationId, _id: { $in: wanted }, deletedAt: null }).select(PRODUCT_FIELDS).session(session).lean();
  return new Map(found.map((p) => [String(p._id), p]));
}

const productBrief = (p) => (p ? { id: p._id, name: p.name, sku: p.sku || '', unit: p.unit || '', tracking: p.tracking || 'none' } : null);

// --- what the pages need ----------------------------------------------------------------------------------

// GET /erp/production/context — the godowns raw material comes out of and what is made goes into.
async function context(req) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const godowns = await Godown.find({ organizationId, active: true }).sort({ isDefault: -1, name: 1 }).select('name isDefault').lean();
  return { godowns: godowns.map((g) => ({ id: g._id, name: g.name, isDefault: Boolean(g.isDefault) })) };
}

// GET /erp/production/products — q (name, SKU, barcode) or ids: with their stock, cost and BOMs.
async function products(req, { q = '', ids, limit = 10 } = {}) {
  const organizationId = orgOf(req);
  const filter = { organizationId, deletedAt: null, active: { $ne: false } };
  if (ids) filter._id = { $in: ids.split(',') };
  else if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: pattern }, { sku: pattern }, { barcode: q }];
  }
  const items = await Product.find(filter).sort({ name: 1 }).limit(ids ? 100 : limit).select(PRODUCT_FIELDS).lean();
  const boms = await BillOfMaterials.find({ organizationId, productId: { $in: items.map((p) => p._id) }, active: true }).select('productId isDefault').lean();
  return items.map((p) => {
    const own = boms.filter((b) => String(b.productId) === String(p._id));
    return {
      ...productBrief(p), quantity: typeof p.stockQty === 'number' ? q3(p.stockQty) : null, unitCostPaise: unitCostOf(p),
      bomId: (own.find((b) => b.isDefault) || own[0])?._id || null, boms: own.length,
    };
  });
}

// --- bills of materials ---------------------------------------------------------------------------------

async function bomOf(req, id, session = null) {
  const bom = mongoose.isValidObjectId(id) ? await BillOfMaterials.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!bom) throw httpError(404, 'NOT_FOUND', 'Bill of materials not found');
  return bom;
}

// Is the product made, round about, from something made from itself? (Active BOMs, a few levels down.)
async function loopsBack(organizationId, productId, itemIds) {
  const target = String(productId);
  const seen = new Set();
  let level = itemIds.map(String);
  for (let depth = 0; level.length && depth < MAX_DEPTH; depth += 1) {
    if (level.includes(target)) return true;
    level.forEach((id) => seen.add(id));
    const boms = await BillOfMaterials.find({ organizationId, productId: { $in: level }, active: true }).select('items.productId').lean();
    level = [...new Set(boms.flatMap((b) => b.items.map((i) => String(i.productId))))].filter((id) => !seen.has(id));
  }
  return false;
}

// The lines as typed (or as they are), checked: products that exist, each once, not the product itself.
async function cleanLines(organizationId, product, body, current = null) {
  const items = body.items ?? (current ? current.items.map(plain) : []);
  const scrap = body.scrap ?? (current ? current.scrap.map(plain) : []);
  const found = await productMap(organizationId, [...items.map((i) => i.productId), ...scrap.map((s) => s.productId)]);
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    const id = String(item.productId);
    const p = found.get(id);
    const field = `items.${index}`;
    if (!p) throw httpError(404, 'NOT_FOUND', `Material ${index + 1}: product not found.`, [{ field: `${field}.productId`, message: 'not found' }]);
    if (id === String(product._id)) throw httpError(422, 'BOM_SELF', `${product.name} cannot be one of its own materials.`, [{ field: `${field}.productId`, message: 'itself' }]);
    if (seen.has(id)) throw httpError(422, 'BOM_ITEM_TWICE', `${p.name} is on the list twice: enter it once, with the whole quantity.`, [{ field: `${field}.productId`, message: 'twice' }]);
    if (q3(item.quantity) <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', `Enter how much ${p.name} it takes.`, [{ field: `${field}.quantity`, message: 'required' }]);
    seen.add(id);
  }
  const scrapSeen = new Set();
  for (const [index, line] of scrap.entries()) {
    const id = String(line.productId);
    const p = found.get(id);
    const field = `scrap.${index}`;
    if (!p) throw httpError(404, 'NOT_FOUND', `Scrap ${index + 1}: product not found.`, [{ field: `${field}.productId`, message: 'not found' }]);
    if (id === String(product._id)) throw httpError(422, 'SCRAP_SELF', `Scrap cannot be ${product.name} itself: count spoilt pieces as rejected when you finish.`, [{ field: `${field}.productId`, message: 'itself' }]);
    if (p.tracking === 'serial') throw httpError(422, 'SCRAP_SERIAL', `${p.name} keeps serial numbers: it cannot be scrap.`, [{ field: `${field}.productId`, message: 'serial' }]);
    if (scrapSeen.has(id)) throw httpError(422, 'BOM_ITEM_TWICE', `${p.name} is on the scrap list twice.`, [{ field: `${field}.productId`, message: 'twice' }]);
    scrapSeen.add(id);
  }
  if (await loopsBack(organizationId, product._id, [...seen])) {
    throw httpError(422, 'BOM_LOOP', `${product.name} cannot be made from something that is itself made from ${product.name}.`, [{ field: 'items', message: 'loop' }]);
  }
  return {
    items: items.map((i) => ({ productId: i.productId, quantity: q3(i.quantity), note: String(i.note || '').trim() })),
    scrap: scrap.map((s) => ({ productId: s.productId, quantity: q3(s.quantity) })),
  };
}

const cleanCosts = (costs = []) => costs.map((c) => ({ name: String(c.name).trim(), amountPaise: Math.round(c.amountPaise) })).filter((c) => c.name);

// A BOM with what it comes to at today's stock costs (an item with no cost yet counts as nothing).
function serializeBom(b, products, extra = {}) {
  const x = plain(b);
  const items = (x.items || []).map((i) => {
    const p = products.get(String(i.productId));
    return {
      id: i._id, productId: i.productId, ...(p ? { name: p.name, sku: p.sku || '', unit: p.unit || '', tracking: p.tracking || 'none' } : { name: '', sku: '', unit: '', tracking: 'none', gone: true }),
      quantity: i.quantity, note: i.note || '', unitCostPaise: unitCostOf(p), costPaise: costOf(p, i.quantity),
      inStock: p && typeof p.stockQty === 'number' ? q3(p.stockQty) : null,
    };
  });
  const scrap = (x.scrap || []).map((s) => {
    const p = products.get(String(s.productId));
    return { id: s._id, productId: s.productId, name: p?.name || '', unit: p?.unit || '', quantity: s.quantity, unitValuePaise: unitCostOf(p), valuePaise: costOf(p, s.quantity), ...(!p && { gone: true }) };
  });
  const otherCosts = (x.otherCosts || []).map((c) => ({ name: c.name, amountPaise: c.amountPaise }));
  const materialPaise = sum(items, 'costPaise');
  const scrapPaise = sum(scrap, 'valuePaise');
  const otherPaise = sum(otherCosts, 'amountPaise');
  const totalPaise = materialPaise - scrapPaise + otherPaise;
  return {
    id: x._id, productId: x.productId, product: productBrief(products.get(String(x.productId))), name: x.name || '', outputQty: x.outputQty,
    items, scrap, otherCosts, isDefault: Boolean(x.isDefault), active: x.active !== false, notes: x.notes || '',
    cost: {
      materialPaise, scrapPaise, otherPaise, totalPaise, unitCostPaise: Math.round(totalPaise / (x.outputQty || 1)),
      noCost: items.filter((i) => !i.unitCostPaise).map((i) => i.name),
    },
    createdByName: x.createdByName || '', createdAt: x.createdAt, updatedAt: x.updatedAt,
    ...extra,
  };
}

const productIdsOf = (boms) => boms.flatMap((b) => [b.productId, ...(b.items || []).map((i) => i.productId), ...(b.scrap || []).map((s) => s.productId)]);

async function bomResult(req, bom, extra = {}) {
  return serializeBom(bom, await productMap(orgOf(req), productIdsOf([bom])), extra);
}

// GET /erp/boms — q: the product or the BOM's name; productId; archived ones with active=false.
async function listBoms(req, { q = '', productId, active = true, page = 1, limit = 50 } = {}) {
  const organizationId = orgOf(req);
  const filter = { organizationId, active };
  if (productId) filter.productId = productId;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    const named = await Product.find({ organizationId, deletedAt: null, $or: [{ name: pattern }, { sku: pattern }] }).select('_id').limit(500).lean();
    filter.$or = [{ productId: { $in: named.map((p) => p._id) } }, { name: pattern }];
  }
  const [items, total] = await Promise.all([
    BillOfMaterials.find(filter).sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    BillOfMaterials.countDocuments(filter),
  ]);
  const found = await productMap(organizationId, productIdsOf(items));
  return { items: items.map((b) => serializeBom(b, found)), pagination: { page, limit, total, hasNextPage: page * limit < total } };
}

// GET /erp/boms/:id — with its production orders.
async function getBom(req, id) {
  const bom = await bomOf(req, id);
  const orders = await ProductionOrder.find({ organizationId: orgOf(req), bomId: bom._id }).sort({ createdAt: -1 }).limit(10).select('number status plannedQty madeQty unit plannedOn completedAt cost').lean();
  return bomResult(req, bom, {
    orders: orders.map((o) => ({ id: o._id, number: o.number, status: o.status, plannedQty: o.plannedQty, madeQty: o.madeQty || 0, unit: o.unit || '', plannedOn: o.plannedOn, completedAt: o.completedAt || null, unitCostPaise: o.cost?.unitCostPaise || 0 })),
  });
}

// POST /erp/boms — a product's first BOM is its default.
async function createBom(req, body) {
  const organizationId = orgOf(req);
  const product = (await productMap(organizationId, [body.productId])).get(String(body.productId));
  if (!product) throw httpError(404, 'NOT_FOUND', 'Product not found', [{ field: 'productId', message: 'not found' }]);
  const { items, scrap } = await cleanLines(organizationId, product, body);
  const bom = await transaction(async (session) => {
    const others = await BillOfMaterials.countDocuments({ organizationId, productId: product._id, active: true }).session(session);
    const isDefault = Boolean(body.isDefault) || !others;
    if (isDefault) await BillOfMaterials.updateMany({ organizationId, productId: product._id, isDefault: true }, { $set: { isDefault: false } }, { session });
    const [made] = await BillOfMaterials.create([{
      organizationId, productId: product._id, name: body.name || '', outputQty: q3(body.outputQty || 1), items, scrap, otherCosts: cleanCosts(body.otherCosts),
      isDefault, notes: body.notes || '', ...creator(req),
    }], { session });
    return made;
  });
  await audit(req, { action: 'bom.created', entityType: 'BillOfMaterials', entityId: bom._id, changes: { product: product.name, items: items.length } });
  return bomResult(req, bom);
}

// PATCH /erp/boms/:id — its lines, costs, name; the default; archived (active false) or back.
async function updateBom(req, id, body) {
  const organizationId = orgOf(req);
  const found = await bomOf(req, id);
  const product = (await productMap(organizationId, [found.productId])).get(String(found.productId));
  const archiving = body.active === false && Object.keys(body).length === 1;
  if (!product && !archiving) throw httpError(409, 'PRODUCT_GONE', 'The product it makes was deleted: this bill of materials can only be archived.');
  const lines = !archiving && (body.items || body.scrap || body.active === true) ? await cleanLines(organizationId, product, body, found) : null;
  const bom = await transaction(async (session) => {
    const doc = await bomOf(req, id, session);
    if (lines) Object.assign(doc, lines);
    if (body.name !== undefined) doc.name = body.name;
    if (body.outputQty !== undefined) doc.outputQty = q3(body.outputQty);
    if (body.otherCosts !== undefined) doc.otherCosts = cleanCosts(body.otherCosts);
    if (body.notes !== undefined) doc.notes = body.notes;
    if (body.active === false && doc.active) {
      doc.active = false;
      if (doc.isDefault) {
        doc.isDefault = false;
        await doc.save({ session });
        const next = await BillOfMaterials.findOne({ organizationId, productId: doc.productId, active: true, _id: { $ne: doc._id } }).sort({ updatedAt: -1 }).session(session);
        if (next) {
          next.isDefault = true;
          await next.save({ session });
        }
      }
    }
    if (body.active === true && !doc.active) {
      doc.active = true;
      const hasDefault = await BillOfMaterials.exists({ organizationId, productId: doc.productId, isDefault: true, _id: { $ne: doc._id } }).session(session);
      if (!hasDefault) doc.isDefault = true;
    }
    if (body.isDefault === true && doc.active && !doc.isDefault) {
      await BillOfMaterials.updateMany({ organizationId, productId: doc.productId, isDefault: true }, { $set: { isDefault: false } }, { session });
      doc.isDefault = true;
    }
    await doc.save({ session });
    return doc;
  });
  await audit(req, { action: 'bom.updated', entityType: 'BillOfMaterials', entityId: bom._id, changes: { fields: Object.keys(body) } });
  return bomResult(req, bom);
}

// --- production orders ------------------------------------------------------------------------------------

async function orderOf(req, id, session = null) {
  const order = mongoose.isValidObjectId(id) ? await ProductionOrder.findOne({ _id: id, organizationId: orgOf(req) }).session(session) : null;
  if (!order) throw httpError(404, 'NOT_FOUND', 'Production order not found');
  return order;
}

function serializeOrder(o, extra = {}) {
  const x = plain(o);
  return {
    id: x._id, number: x.number, financialYear: x.financialYear, productId: x.productId, name: x.name, unit: x.unit || '',
    bomId: x.bomId || null, bomName: x.bomName || '', plannedQty: x.plannedQty, madeQty: x.madeQty || 0, rejectedQty: x.rejectedQty || 0,
    plannedOn: x.plannedOn, startedAt: x.startedAt || null, completedAt: x.completedAt || null,
    materialGodownId: x.materialGodownId, outputGodownId: x.outputGodownId, status: x.status, notes: x.notes || '',
    materials: (x.materials || []).map((l) => {
      const used = q3((l.issuedQty || 0) - (l.returnedQty || 0));
      return {
        id: l._id, productId: l.productId, name: l.name, unit: l.unit || '', plannedQty: l.plannedQty || 0, issuedQty: l.issuedQty || 0, returnedQty: l.returnedQty || 0,
        usedQty: used, toIssueQty: Math.max(q3((l.plannedQty || 0) - used), 0), valuePaise: l.valuePaise || 0,
      };
    }),
    scrap: (x.scrap || []).map((s) => ({ id: s._id, productId: s.productId, name: s.name, unit: s.unit || '', plannedQty: s.plannedQty || 0, quantity: s.quantity || 0, unitValuePaise: s.unitValuePaise || 0, valuePaise: s.valuePaise || 0 })),
    otherCosts: (x.otherCosts || []).map((c) => ({ name: c.name, amountPaise: c.amountPaise })),
    cost: {
      materialPaise: x.cost?.materialPaise || 0, scrapPaise: x.cost?.scrapPaise || 0, otherPaise: x.cost?.otherPaise || 0,
      totalPaise: x.cost?.totalPaise || 0, unitCostPaise: x.cost?.unitCostPaise || 0,
    },
    batchNo: x.batchNo || '', expiry: x.expiry || null, serials: x.serials || [],
    cancelledAt: x.cancelledAt || null, cancelReason: x.cancelReason || '', createdByName: x.createdByName || '', createdAt: x.createdAt,
    ...extra,
  };
}

// GET /erp/production — status: one, or open (planned and in progress); with the page's numbers.
async function listOrders(req, { q = '', status, productId, from, to, page = 1, limit = 50 } = {}) {
  const organizationId = orgOf(req);
  const filter = { organizationId, ...rangeOf('plannedOn', from, to) };
  if (status === 'open') filter.status = { $in: ['planned', 'in_progress'] };
  else if (status) filter.status = status;
  if (productId) filter.productId = productId;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { name: pattern }, { bomName: pattern }];
  }
  const monthStart = indiaStart(`${today().slice(0, 7)}-01`);
  const [items, total, open, month] = await Promise.all([
    ProductionOrder.find(filter).sort({ plannedOn: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ProductionOrder.countDocuments(filter),
    ProductionOrder.aggregate([{ $match: { organizationId: oid(organizationId), status: { $in: ['planned', 'in_progress'] } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ProductionOrder.aggregate([{ $match: { organizationId: oid(organizationId), status: 'completed', completedAt: { $gte: monthStart } } }, { $group: { _id: null, n: { $sum: 1 }, v: { $sum: '$cost.totalPaise' } } }]),
  ]);
  const count = (key) => open.find((g) => g._id === key)?.n || 0;
  return {
    items: items.map((o) => serializeOrder(o)),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
    summary: { planned: count('planned'), inProgress: count('in_progress'), finishedThisMonth: month[0]?.n || 0, madeThisMonthPaise: month[0]?.v || 0 },
  };
}

// GET /erp/production/:id — with the godowns, the stock of each material in its godown, what the
// materials issued so far cost, what it should come to (at today's costs), and its stock lines.
async function getOrder(req, id) {
  const organizationId = orgOf(req);
  const order = await orderOf(req, id);
  const materialIds = order.materials.map((l) => l.productId);
  const [godowns, balances, moves, found] = await Promise.all([
    Godown.find({ organizationId, _id: { $in: [order.materialGodownId, order.outputGodownId] } }).select('name').lean(),
    StockBalance.aggregate([
      { $match: { organizationId: oid(organizationId), godownId: oid(order.materialGodownId), productId: { $in: materialIds.map(oid) } } },
      { $group: { _id: '$productId', quantity: { $sum: '$quantity' } } },
    ]),
    StockMove.find({ organizationId, 'ref.kind': 'production', 'ref.id': order._id }).sort({ at: 1, _id: 1 }).lean(),
    productMap(organizationId, [order.productId, ...materialIds, ...order.scrap.map((s) => s.productId)]),
  ]);
  const nameOf = (gid) => godowns.find((g) => String(g._id) === String(gid))?.name || '';
  const stock = new Map(balances.map((b) => [String(b._id), q3(b.quantity)]));
  const issuedValue = -moves.filter((m) => MATERIAL_KINDS.includes(m.kind) && !m.reverses).reduce((total, m) => total + m.valuePaise, 0);
  const plannedMaterial = order.materials.reduce((total, l) => total + costOf(found.get(String(l.productId)), l.plannedQty), 0);
  const plannedScrap = order.scrap.reduce((total, s) => total + costOf(found.get(String(s.productId)), s.plannedQty), 0);
  const plannedOther = sum(order.otherCosts, 'amountPaise');
  const result = serializeOrder(order, {
    materialGodownName: nameOf(order.materialGodownId), outputGodownName: nameOf(order.outputGodownId),
    product: productBrief(found.get(String(order.productId))),
    issuedValuePaise: issuedValue,
    estimate: { materialPaise: plannedMaterial, scrapPaise: plannedScrap, otherPaise: plannedOther, unitCostPaise: Math.round((plannedMaterial - plannedScrap + plannedOther) / (order.plannedQty || 1)) },
    moves: moves.map((m) => ({
      id: m._id, at: m.at, kind: m.kind, productId: m.productId, name: found.get(String(m.productId))?.name || '', unit: found.get(String(m.productId))?.unit || '',
      quantity: m.quantity, valuePaise: m.valuePaise, batchNo: m.batchNo || '', serials: m.serials || [], reverses: Boolean(m.reverses), byName: m.byName || '',
    })),
  });
  for (const line of result.materials) {
    const p = found.get(String(line.productId));
    line.inStock = stock.get(String(line.productId)) || 0;
    line.tracking = p?.tracking || 'none';
    line.unitCostPaise = unitCostOf(p);
  }
  return result;
}

// The materials a BOM needs for a quantity (pieces of a product with serial numbers: whole ones).
function materialsFor(bom, quantity, found) {
  const factor = quantity / bom.outputQty;
  return bom.items.map((i) => {
    const p = found.get(String(i.productId));
    let planned = q3(i.quantity * factor);
    if (p.tracking === 'serial') planned = Math.ceil(planned - EPSILON);
    return { productId: p._id, name: p.name, unit: p.unit || '', plannedQty: planned };
  });
}

// POST /erp/production — plan: the product, its BOM (else its default), how many; the godowns.
async function createOrder(req, body) {
  const organizationId = orgOf(req);
  await inventory.ensureInventory(organizationId);
  const product = (await productMap(organizationId, [body.productId])).get(String(body.productId));
  if (!product) throw httpError(404, 'NOT_FOUND', 'Product not found', [{ field: 'productId', message: 'not found' }]);
  let bom;
  if (body.bomId) {
    bom = await bomOf(req, body.bomId);
    if (String(bom.productId) !== String(product._id) || !bom.active) throw httpError(422, 'BOM_NOT_FOR_PRODUCT', `That bill of materials is not one of ${product.name}'s.`, [{ field: 'bomId', message: 'other product' }]);
  } else {
    bom = await BillOfMaterials.findOne({ organizationId, productId: product._id, active: true }).sort({ isDefault: -1, updatedAt: -1 });
  }
  if (!bom) throw httpError(422, 'NO_BOM', `${product.name} has no bill of materials yet: make one first.`, [{ field: 'productId', message: 'no BOM' }]);
  const found = await productMap(organizationId, [...bom.items.map((i) => i.productId), ...bom.scrap.map((s) => s.productId)]);
  if (bom.items.some((i) => !found.has(String(i.productId)))) throw httpError(409, 'BOM_PRODUCT_GONE', `A material on ${product.name}'s bill of materials was deleted: update the bill of materials first.`);
  const quantity = q3(body.quantity);
  if (quantity <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter how many to make.', [{ field: 'quantity', message: 'required' }]);
  if (product.tracking === 'serial' && !Number.isInteger(quantity)) throw httpError(422, 'WHOLE_PIECES', `${product.name} keeps serial numbers: make whole pieces.`, [{ field: 'quantity', message: 'whole' }]);
  const [materialGodown, outputGodown] = await Promise.all([purchase.godownOf(req, body.materialGodownId), purchase.godownOf(req, body.outputGodownId)]);
  const factor = quantity / bom.outputQty;
  const order = await transaction(async (session) => {
    const { number, financialYear } = await purchase.numberFor(organizationId, 'production', dayToDate(today()), session);
    const [made] = await ProductionOrder.create([{
      organizationId, number, financialYear, productId: product._id, name: product.name, unit: product.unit || '', bomId: bom._id, bomName: bom.name || '',
      plannedQty: quantity, plannedOn: dayToDate(body.plannedOn || today()), materialGodownId: materialGodown._id, outputGodownId: outputGodown._id,
      materials: materialsFor(bom, quantity, found),
      scrap: bom.scrap.filter((s) => found.has(String(s.productId))).map((s) => {
        const p = found.get(String(s.productId));
        return { productId: p._id, name: p.name, unit: p.unit || '', plannedQty: q3(s.quantity * factor) };
      }),
      otherCosts: bom.otherCosts.map((c) => ({ name: c.name, amountPaise: Math.round(c.amountPaise * factor) })),
      notes: body.notes || '', status: 'planned', ...creator(req),
    }], { session });
    return made;
  });
  await audit(req, { action: 'production.planned', entityType: 'ProductionOrder', entityId: order._id, changes: { number: order.number, product: order.name, quantity } });
  return getOrder(req, order._id);
}

function checkOpen(order) {
  if (CLOSED[order.status]) throw httpError(409, 'PRODUCTION_CLOSED', `${order.number} is ${CLOSED[order.status]}.`);
}

// POST /erp/production/:id/issue — raw material out of the godown: the lines given (lineId, or a
// productId not planned), else what is still to issue of each planned line.
async function issue(req, id, body) {
  const organizationId = orgOf(req);
  const at = stockMoment(body.date);
  let order;
  let moves = [];
  await mongoose.connection.transaction(async (session) => {
    order = await orderOf(req, id, session);
    checkOpen(order);
    const wanted = body.items?.length
      ? body.items
      : order.materials.map((l) => ({ lineId: String(l._id), quantity: q3(l.plannedQty - (l.issuedQty - l.returnedQty)) })).filter((i) => i.quantity > EPSILON);
    const lines = [];
    for (const [index, item] of wanted.entries()) {
      let line = item.lineId ? order.materials.id(item.lineId) : order.materials.find((m) => String(m.productId) === String(item.productId));
      if (item.lineId && !line) throw httpError(422, 'LINE_NOT_FOUND', `Line ${index + 1} is not on ${order.number}.`, [{ field: `items.${index}.lineId`, message: 'not found' }]);
      if (!line) {
        const p = (await productMap(organizationId, [item.productId], session)).get(String(item.productId));
        if (!p) throw httpError(404, 'NOT_FOUND', `Line ${index + 1}: product not found.`, [{ field: `items.${index}.productId`, message: 'not found' }]);
        if (String(p._id) === String(order.productId)) throw httpError(422, 'BOM_SELF', `${p.name} cannot be one of its own materials.`, [{ field: `items.${index}.productId`, message: 'itself' }]);
        order.materials.push({ productId: p._id, name: p.name, unit: p.unit || '', plannedQty: 0 });
        line = order.materials[order.materials.length - 1];
      }
      const quantity = q3(item.quantity);
      if (quantity > EPSILON) lines.push({ line, quantity, batchNo: item.batchNo, serials: item.serials });
    }
    if (!lines.length) throw httpError(422, 'NOTHING_TO_ISSUE', 'Everything planned is issued already: enter what more to issue.');
    moves = await inventory.post(organizationId, lines.map(({ line, quantity, batchNo, serials }) => ({
      productId: line.productId, godownId: order.materialGodownId, quantity: -quantity, kind: 'consumption', batchNo, serials,
    })), { session, by: by(req), ref: refOf(order), group: order._id, at, note: body.note || `${order.number} · ${order.name}` });
    for (const { line, quantity } of lines) line.issuedQty = q3(line.issuedQty + quantity);
    order.status = 'in_progress';
    if (!order.startedAt) order.startedAt = at;
    await order.save({ session });
  });
  await inventory.checkLowStock(organizationId, moves.map((m) => m.productId));
  await audit(req, { action: 'production.issued', entityType: 'ProductionOrder', entityId: order._id, changes: { number: order.number, lines: moves.length } });
  return getOrder(req, order._id);
}

// POST /erp/production/:id/finish — what was made comes in at its cost. materials: what each line
// used (not given: what is out on it, else the plan) — more is issued, what was left over comes back.
async function finish(req, id, body) {
  const organizationId = orgOf(req);
  const at = stockMoment(body.date);
  let order;
  let moves = [];
  await mongoose.connection.transaction(async (session) => {
    moves = [];
    order = await orderOf(req, id, session);
    checkOpen(order);
    const product = (await productMap(organizationId, [order.productId], session)).get(String(order.productId));
    if (!product) throw httpError(409, 'PRODUCT_GONE', `${order.name} was deleted: this order cannot be finished.`);
    const madeQty = q3(body.madeQty);
    if (madeQty <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter how many were made.', [{ field: 'madeQty', message: 'required' }]);
    if (product.tracking === 'serial' && !Number.isInteger(madeQty)) throw httpError(422, 'WHOLE_PIECES', `${product.name} keeps serial numbers: whole pieces only.`, [{ field: 'madeQty', message: 'whole' }]);
    const ctx = { session, by: by(req), ref: refOf(order), group: order._id, at, note: body.note || `${order.number} · ${order.name}` };

    // 1. The raw material as used: more out of the godown, or what was left over back in.
    const given = new Map();
    for (const [index, m] of (body.materials || []).entries()) {
      if (!order.materials.id(m.lineId)) throw httpError(422, 'LINE_NOT_FOUND', `Line ${index + 1} is not on ${order.number}.`, [{ field: `materials.${index}.lineId`, message: 'not found' }]);
      given.set(String(m.lineId), q3(m.usedQty));
    }
    const plan = order.materials.map((line) => {
      const out = q3(line.issuedQty - line.returnedQty);
      const used = given.has(String(line._id)) ? given.get(String(line._id)) : out > EPSILON ? out : line.plannedQty;
      return { line, out, used };
    });
    if (!plan.some((p) => p.used > EPSILON)) throw httpError(422, 'NO_MATERIAL_USED', 'Enter the raw material used: something must go into what was made.', [{ field: 'materials', message: 'none used' }]);
    const more = plan.filter((p) => p.used > p.out + EPSILON);
    if (more.length) {
      moves.push(...await inventory.post(organizationId, more.map((p) => ({
        productId: p.line.productId, godownId: order.materialGodownId, quantity: -q3(p.used - p.out), kind: 'consumption',
      })), ctx));
      for (const p of more) p.line.issuedQty = q3(p.line.issuedQty + (p.used - p.out));
    }
    for (const p of plan.filter((x) => x.out > x.used + EPSILON)) {
      const quantity = q3(p.out - p.used);
      const outs = await StockMove.find({ organizationId, 'ref.kind': 'production', 'ref.id': order._id, productId: p.line.productId, kind: 'consumption', reversedBy: null }).session(session);
      moves.push(...await inventory.bringBack(organizationId, outs, quantity, ctx, { kind: 'consumption_return' }, session));
      p.line.returnedQty = q3(p.line.returnedQty + quantity);
    }

    // 2. What the materials used cost: as they went out, less what came back.
    const materialMoves = await StockMove.find({ organizationId, 'ref.kind': 'production', 'ref.id': order._id, kind: { $in: MATERIAL_KINDS }, reverses: null }).session(session).lean();
    for (const line of order.materials) {
      line.valuePaise = -materialMoves.filter((m) => String(m.productId) === String(line.productId)).reduce((total, m) => total + m.valuePaise, 0);
    }
    const materialPaise = sum(order.materials, 'valuePaise');

    // 3. The scrap (into stock at its value) and the other costs.
    const scrapIn = body.scrap ?? order.scrap.map((s) => ({ productId: s.productId, quantity: s.plannedQty }));
    const scrapProducts = await productMap(organizationId, scrapIn.map((s) => s.productId), session);
    const scrap = scrapIn.map((s, index) => {
      const p = scrapProducts.get(String(s.productId));
      if (!p) throw httpError(404, 'NOT_FOUND', `Scrap ${index + 1}: product not found.`, [{ field: `scrap.${index}.productId`, message: 'not found' }]);
      if (String(p._id) === String(order.productId)) throw httpError(422, 'SCRAP_SELF', `Scrap cannot be ${p.name} itself: count spoilt pieces as rejected.`, [{ field: `scrap.${index}.productId`, message: 'itself' }]);
      if (p.tracking === 'serial') throw httpError(422, 'SCRAP_SERIAL', `${p.name} keeps serial numbers: it cannot be scrap.`, [{ field: `scrap.${index}.productId`, message: 'serial' }]);
      const quantity = q3(s.quantity);
      const unitValuePaise = s.unitValuePaise ?? unitCostOf(p);
      const planned = order.scrap.find((x) => String(x.productId) === String(p._id))?.plannedQty || 0;
      return { productId: p._id, name: p.name, unit: p.unit || '', plannedQty: planned, quantity, unitValuePaise, valuePaise: Math.round(quantity * unitValuePaise) };
    });
    const scrapPaise = sum(scrap, 'valuePaise');
    const otherCosts = body.otherCosts ? cleanCosts(body.otherCosts) : order.otherCosts.map((c) => ({ name: c.name, amountPaise: c.amountPaise }));
    const otherPaise = sum(otherCosts, 'amountPaise');
    const totalPaise = materialPaise - scrapPaise + otherPaise;
    if (totalPaise < 0) throw httpError(422, 'SCRAP_TOO_DEAR', 'The scrap is valued at more than the materials used: lower its value.', [{ field: 'scrap', message: 'too high' }]);

    // 4. What was made, and the scrap, into the godown.
    moves.push(...await inventory.post(organizationId, [
      { productId: order.productId, godownId: order.outputGodownId, quantity: madeQty, kind: 'production_in', unitCostPaise: totalPaise / madeQty, batchNo: body.batchNo, expiry: body.expiry, serials: body.serials },
      ...scrap.filter((s) => s.quantity > EPSILON).map((s) => ({ productId: s.productId, godownId: order.outputGodownId, quantity: s.quantity, kind: 'production_in', unitCostPaise: s.unitValuePaise, loose: true })),
    ], ctx));

    order.madeQty = madeQty;
    order.rejectedQty = q3(body.rejectedQty || 0);
    order.scrap = scrap;
    order.otherCosts = otherCosts;
    order.cost = { materialPaise, scrapPaise, otherPaise, totalPaise, unitCostPaise: Math.round(totalPaise / madeQty) };
    order.batchNo = String(body.batchNo || '').trim();
    order.expiry = body.expiry ? new Date(body.expiry) : undefined;
    order.serials = body.serials?.length ? body.serials : undefined;
    order.status = 'completed';
    order.completedAt = at;
    if (!order.startedAt) order.startedAt = at;
    await order.save({ session });
  });
  await inventory.checkLowStock(organizationId, moves.map((m) => m.productId));
  await audit(req, { action: 'production.finished', entityType: 'ProductionOrder', entityId: order._id, changes: { number: order.number, made: order.madeQty, unitCostPaise: order.cost.unitCostPaise } });
  return getOrder(req, order._id);
}

// POST /erp/production/:id/cancel — planned: closed; in progress: the materials come back; finished
// (undone): what was made and its scrap go out of stock again (they must still be there), then the
// materials come back.
async function cancel(req, id, { reason = '' } = {}) {
  const organizationId = orgOf(req);
  let order;
  let made = [];
  await mongoose.connection.transaction(async (session) => {
    made = [];
    order = await orderOf(req, id, session);
    if (order.status === 'cancelled') throw httpError(409, 'PRODUCTION_CLOSED', `${order.number} is cancelled already.`);
    const moves = await StockMove.find({ organizationId, 'ref.kind': 'production', 'ref.id': order._id, reversedBy: null, reverses: null }).session(session);
    const ctx = { by: by(req), ref: refOf(order), group: new mongoose.Types.ObjectId(), note: reason ? `${order.number} cancelled: ${reason}` : `${order.number} cancelled` };
    const madeLines = moves.filter((m) => m.kind === 'production_in');
    if (madeLines.length) {
      try {
        made.push(...await inventory.reverse(organizationId, madeLines, ctx, session));
      } catch (error) {
        if (error.code === 'NOT_ENOUGH_STOCK') throw httpError(409, 'MADE_GOODS_GONE', `Some of what ${order.number} made (or its scrap) has left the godown — sold, used or moved: it cannot be undone.`);
        throw error;
      }
    }
    const used = moves.filter((m) => m.kind === 'consumption');
    if (used.length) made.push(...await inventory.reverse(organizationId, used, ctx, session));
    order.status = 'cancelled';
    order.cancelledAt = new Date();
    order.cancelReason = reason;
    await order.save({ session });
  });
  await inventory.checkLowStock(organizationId, made.map((m) => m.productId));
  await audit(req, { action: 'production.cancelled', entityType: 'ProductionOrder', entityId: order._id, changes: { number: order.number, reason, lines: made.length } });
  return getOrder(req, order._id);
}

module.exports = {
  context, products, listBoms, getBom, createBom, updateBom, listOrders, getOrder, createOrder, issue, finish, cancel, serializeBom, serializeOrder,
};
