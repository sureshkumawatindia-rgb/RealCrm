const mongoose = require('mongoose');
const Godown = require('../models/Godown');
const Product = require('../models/Product');
const StockMove = require('../models/StockMove');
const StockBalance = require('../models/StockBalance');
const StockSerial = require('../models/StockSerial');
const OrganizationMember = require('../models/OrganizationMember');
const httpError = require('../utils/httpError');
const logger = require('../config/logger');

// agreem360 ERP's stock (Phase 1B of docs/SUITE_10_PHASES_PLAN.md; D157, docs/ERP.md).
//
// The stock ledger: every movement is a line (StockMove) in the product's base unit, + in, − out,
// never changed (a mistake is undone by a reversing line). Each line updates, in one transaction,
// the godown's balance (StockBalance, per batch for products that keep batches), the product's
// total (Product.stockQty, which the CRM's pages read as before) and its value at the weighted
// average cost (Product.stockValuePaise): stock coming in at its cost moves the average; stock
// going out leaves at the average. Stock never goes below zero.
//
// Products that keep batches (expiry dates) take stock out first-expiring-first-out unless a batch
// is chosen; products that keep serial numbers take the oldest pieces unless the pieces are chosen.

const EPSILON = 0.0005;
const q3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const DEFAULT_GODOWN = 'Main godown';
const MAX_LINES = 200;

// A unit cost for stock already there: the average, else the usual buying rate, else nothing.
function averageCost(product) {
  const quantity = Number(product.stockQty) || 0;
  if (quantity > EPSILON && Number.isFinite(product.stockValuePaise)) return product.stockValuePaise / quantity;
  return Number(product.purchasePricePaise) || 0;
}

// "2 box" → 24 when a box is 12 of the product's own unit.
function toBaseQuantity(product, quantity, unit) {
  const value = Number(quantity);
  if (!Number.isFinite(value)) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter a quantity.');
  if (!unit || unit === product.unit) return q3(value);
  const other = (product.units || []).find((u) => u.name === unit);
  if (!other) throw httpError(422, 'UNKNOWN_UNIT', `${product.name} has no unit "${unit}".`);
  return q3(value * other.factor);
}

// --- godowns -----------------------------------------------------------------------------------

async function defaultGodown(organizationId, session = null) {
  const found = await Godown.findOne({ organizationId, isDefault: true }).session(session);
  if (found) return found;
  const first = await Godown.findOne({ organizationId, active: true }).sort({ createdAt: 1 }).session(session);
  try {
    if (first) {
      first.isDefault = true;
      await first.save({ session });
      return first;
    }
    const [made] = await Godown.create([{ organizationId, name: DEFAULT_GODOWN, code: 'MAIN', isDefault: true }], { session });
    return made;
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return Godown.findOne({ organizationId, isDefault: true }).session(session); // made at the same moment elsewhere
  }
}

// --- posting -----------------------------------------------------------------------------------

async function balanceIn(organizationId, product, godownId, batchNo, expiry, quantity, session) {
  await StockBalance.updateOne(
    { organizationId, productId: product._id, godownId, batchNo },
    { $inc: { quantity }, ...(expiry && { $set: { expiry } }) },
    { upsert: true, session },
  );
}

// The product's total and value after a line (never a tiny remainder once it is all gone).
async function productBy(product, quantity, valuePaise, ledgerOnly, session) {
  await Product.updateOne({ _id: product._id }, { $inc: { ...(!ledgerOnly && { stockQty: quantity }), stockValuePaise: valuePaise } }, { session });
  await Product.updateOne({ _id: product._id, stockQty: { $lte: EPSILON } }, { $set: { stockQty: 0, stockValuePaise: 0 } }, { session });
}

function moveDoc(organizationId, product, godownId, line, ctx, quantity, unitCostPaise, extra = {}) {
  return {
    organizationId,
    productId: product._id,
    godownId,
    kind: line.kind,
    quantity,
    unitCostPaise: Math.round(unitCostPaise),
    valuePaise: Math.round(quantity * unitCostPaise),
    at: line.at || ctx.at || new Date(),
    ref: ctx.ref || line.ref,
    group: ctx.group,
    reason: line.reason,
    note: String(line.note ?? ctx.note ?? '').slice(0, 300),
    reverses: line.reverses,
    byMemberId: ctx.by?.memberId,
    byName: ctx.by?.name || '',
    ...(line.entered && { entered: line.entered }),
    ...(line.returnOf && { returnOf: line.returnOf }),
    ...extra,
  };
}

async function postIn(organizationId, product, godown, line, ctx, session) {
  const quantity = q3(line.quantity);
  const tracking = product.tracking || 'none';
  const loose = line.loose || line.kind === 'reconcile' || Boolean(line.reverses); // no batch or serials asked
  const batchNo = tracking === 'batch' ? String(line.batchNo || '').trim() : '';
  if (tracking === 'batch' && !batchNo && !loose) throw httpError(422, 'BATCH_REQUIRED', `${product.name} keeps batches: enter the batch number.`);
  const expiry = tracking === 'batch' && line.expiry ? new Date(line.expiry) : null;
  let serials = [];
  if (tracking === 'serial') {
    serials = [...new Set((line.serials || []).map((s) => String(s).trim()).filter(Boolean))];
    if (!loose && serials.length !== quantity) throw httpError(422, 'SERIALS_REQUIRED', `${product.name} keeps serial numbers: enter ${quantity} of them, one per piece.`);
    if (serials.length) {
      const present = await StockSerial.find({ organizationId, productId: product._id, serial: { $in: serials }, status: 'in' }).select('serial').session(session).lean();
      if (present.length) throw httpError(409, 'SERIAL_IN_STOCK', `Already in stock: ${present.map((s) => s.serial).join(', ')}.`);
    }
  }
  const unitCost = line.unitCostPaise ?? averageCost(product);
  const [move] = await StockMove.create([moveDoc(organizationId, product, godown._id, line, ctx, quantity, unitCost, {
    batchNo, ...(expiry && { expiry }), ...(serials.length && { serials }),
  })], { session });
  await balanceIn(organizationId, product, godown._id, batchNo, expiry, quantity, session);
  await productBy(product, quantity, move.valuePaise, ctx.ledgerOnly, session);
  for (const serial of serials) {
    await StockSerial.updateOne(
      { organizationId, productId: product._id, serial },
      { $set: { godownId: godown._id, status: 'in', inMoveId: move._id }, $unset: { outMoveId: 1 } },
      { upsert: true, session },
    );
  }
  return [move];
}

// Which batches the stock goes out of: the chosen one, else the first to expire.
async function allocate(organizationId, product, godownId, need, batchNo, session) {
  const filter = { organizationId, productId: product._id, godownId, quantity: { $gt: EPSILON } };
  if ((product.tracking || 'none') === 'batch' && batchNo) filter.batchNo = batchNo;
  const balances = await StockBalance.find(filter).session(session).lean();
  balances.sort((a, b) => (a.expiry ? a.expiry.getTime() : Infinity) - (b.expiry ? b.expiry.getTime() : Infinity) || a.batchNo.localeCompare(b.batchNo));
  const available = q3(balances.reduce((sum, b) => sum + b.quantity, 0));
  const parts = [];
  let left = need;
  for (const balance of balances) {
    if (left <= EPSILON) break;
    const take = q3(Math.min(balance.quantity, left));
    parts.push({ batchNo: balance.batchNo, expiry: balance.expiry, quantity: take });
    left = q3(left - take);
  }
  return { parts, available };
}

async function postOut(organizationId, product, godown, line, ctx, session) {
  let need = q3(-line.quantity);
  const tracking = product.tracking || 'none';
  const { parts, available } = await allocate(organizationId, product, godown._id, need, tracking === 'batch' ? String(line.batchNo || '').trim() : '', session);
  if (available + EPSILON < need) {
    if (!ctx.allowShort) {
      throw httpError(409, 'NOT_ENOUGH_STOCK', `Only ${available} ${product.unit} of ${product.name} in ${godown.name}.`, [{ field: 'quantity', message: String(available) }]);
    }
    need = available;
    if (need <= EPSILON) return [];
  }
  let chosen = [];
  if (tracking === 'serial') {
    const asked = [...new Set((line.serials || []).map((s) => String(s).trim()).filter(Boolean))];
    if (asked.length) {
      if (asked.length !== need) throw httpError(422, 'SERIALS_REQUIRED', `Choose ${need} serial numbers, one per piece.`);
      const found = await StockSerial.find({ organizationId, productId: product._id, godownId: godown._id, status: 'in', serial: { $in: asked } }).session(session);
      if (found.length !== asked.length) throw httpError(409, 'SERIAL_NOT_HERE', `Not in ${godown.name}: ${asked.filter((s) => !found.some((f) => f.serial === s)).join(', ')}.`);
      chosen = found;
    } else {
      chosen = await StockSerial.find({ organizationId, productId: product._id, godownId: godown._id, status: 'in' }).sort({ createdAt: 1, _id: 1 }).limit(need).session(session);
    }
  }
  const unitCost = line.unitCostPaise ?? averageCost(product);
  const moves = [];
  let value = 0;
  let serialAt = 0;
  for (const part of parts) {
    const take = part.quantity;
    const pieces = tracking === 'serial' ? chosen.slice(serialAt, serialAt + take) : [];
    serialAt += pieces.length;
    const [move] = await StockMove.create([moveDoc(organizationId, product, godown._id, line, ctx, -take, unitCost, {
      batchNo: part.batchNo, ...(part.expiry && { expiry: part.expiry }), ...(pieces.length && { serials: pieces.map((p) => p.serial) }),
    })], { session });
    await StockBalance.updateOne({ organizationId, productId: product._id, godownId: godown._id, batchNo: part.batchNo }, { $inc: { quantity: -take } }, { session });
    for (const piece of pieces) {
      await StockSerial.updateOne({ _id: piece._id }, { $set: { status: 'out', outMoveId: move._id } }, { session });
    }
    value += move.valuePaise;
    moves.push(move);
  }
  await productBy(product, q3(moves.reduce((sum, m) => sum + m.quantity, 0)), value, ctx.ledgerOnly, session);
  return moves;
}

async function postLine(organizationId, line, ctx, session) {
  const product = await Product.findOne({ _id: line.productId, organizationId, deletedAt: null }).session(session);
  if (!product) throw httpError(404, 'NOT_FOUND', 'Product not found');
  const godown = await Godown.findOne({ _id: line.godownId, organizationId }).session(session);
  if (!godown || (!godown.active && line.quantity > 0)) throw httpError(404, 'GODOWN_NOT_FOUND', 'Godown not found');
  const quantity = q3(line.quantity);
  if (Math.abs(quantity) <= EPSILON) throw httpError(422, 'QUANTITY_REQUIRED', 'Enter a quantity above zero.');
  if ((product.tracking || 'none') === 'serial' && !Number.isInteger(quantity) && !ctx.ledgerOnly) {
    throw httpError(422, 'WHOLE_PIECES', `${product.name} keeps serial numbers: whole pieces only.`);
  }
  const full = { ...line, quantity };
  return quantity > 0 ? postIn(organizationId, product, godown, full, ctx, session) : postOut(organizationId, product, godown, full, ctx, session);
}

// Posts lines, in the caller's transaction (ctx.session) or one of its own.
// ctx: { session, by: { memberId, name }, ref, group, at, note, allowShort, ledgerOnly }
async function post(organizationId, lines, ctx = {}) {
  if (!lines.length) return [];
  if (lines.length > MAX_LINES) throw httpError(422, 'TOO_MANY_LINES', `At most ${MAX_LINES} lines at once.`);
  const run = async (session) => {
    const moves = [];
    for (const line of lines) moves.push(...await postLine(organizationId, line, ctx, session));
    return moves;
  };
  if (ctx.session) return run(ctx.session);
  let moves = [];
  await mongoose.connection.transaction(async (session) => {
    moves = await run(session);
  });
  return moves;
}

// --- low stock ---------------------------------------------------------------------------------

// After a posting: a product that reached its reorder level rings the bell (owners, admins and
// whoever keeps the stock) once, until it is back above the level.
async function checkLowStock(organizationId, productIds) {
  const ids = [...new Set(productIds.map(String))];
  if (!ids.length) return;
  try {
    const products = await Product.find({ _id: { $in: ids }, organizationId, reorderLevel: { $gt: 0 } }).select('name unit stockQty reorderLevel lowStockAlertAt').lean();
    const back = products.filter((p) => p.lowStockAlertAt && (p.stockQty || 0) > p.reorderLevel).map((p) => p._id);
    if (back.length) await Product.updateMany({ _id: { $in: back } }, { $unset: { lowStockAlertAt: 1 } });
    const low = products.filter((p) => !p.lowStockAlertAt && (p.stockQty || 0) <= p.reorderLevel);
    if (!low.length) return;
    const members = await OrganizationMember.find({ organizationId, status: 'active', $or: [{ role: { $in: ['owner', 'admin'] } }, { modules: 'inventory' }] }).select('_id').lean();
    const notifications = require('./notificationService'); // eslint-disable-line global-require
    for (const product of low) {
      const marked = await Product.updateOne({ _id: product._id, lowStockAlertAt: null }, { $set: { lowStockAlertAt: new Date() } });
      if (!marked.modifiedCount) continue; // another posting rang it
      await notifications.notify(organizationId, members.map((m) => m._id), {
        title: `Low stock: ${product.name}`,
        body: `${q3(product.stockQty || 0)} ${product.unit || ''} left; reorder level ${product.reorderLevel}.`,
        link: `erp-stock.html?product=${product._id}`,
        source: 'erp',
      });
    }
  } catch (error) {
    logger.error(`Low stock check failed: ${error.message}`); // the bell is a convenience
  }
}

// --- the first use, and stock changed while ERP was off -----------------------------------------

const started = new Map();
// The default godown, and every product's quantity in the ledger: a product with a quantity but no
// line yet starts with it as its opening stock; one whose quantity changed while ERP was off (orders
// still take stock then) gets one "reconcile" line. Once per company per server start, and again
// whenever ERP is turned on.
function ensureInventory(organizationId, { force = false } = {}) {
  const key = String(organizationId);
  if (!force && started.has(key)) return started.get(key);
  const work = (async () => {
    const godown = await defaultGodown(organizationId);
    const products = await Product.find({ organizationId, deletedAt: null, stockQty: { $type: 'number' } }).select('stockQty stockValuePaise purchasePricePaise').lean();
    if (!products.length) return godown;
    const [totals, withLines] = await Promise.all([
      StockBalance.aggregate([{ $match: { organizationId: oid(organizationId) } }, { $group: { _id: '$productId', quantity: { $sum: '$quantity' } } }]),
      StockMove.distinct('productId', { organizationId }),
    ]);
    const inLedger = new Map(totals.map((t) => [String(t._id), q3(t.quantity)]));
    const hasLines = new Set(withLines.map(String));
    for (const product of products) {
      const diff = q3(product.stockQty - (inLedger.get(String(product._id)) || 0));
      if (Math.abs(diff) <= EPSILON) continue;
      const first = !hasLines.has(String(product._id));
      // The quantity is already the product's: only the ledger, the godown and the value move.
      if (first) await Product.updateOne({ _id: product._id }, { $set: { stockValuePaise: 0 } });
      const fresh = await Product.findById(product._id).lean();
      const unitCostPaise = first ? (Number(product.purchasePricePaise) || 0) : averageCost({ ...fresh, stockQty: fresh.stockQty - diff });
      await post(organizationId, [{ productId: product._id, godownId: godown._id, quantity: diff, kind: first ? 'opening' : 'reconcile', unitCostPaise, loose: true, note: first ? 'Stock when ERP started' : 'Stock changed while ERP was off' }], {
        ledgerOnly: true, allowShort: true, ref: { kind: first ? 'opening' : 'reconcile' }, by: { name: 'agreem360' },
      });
    }
    return godown;
  })();
  started.set(key, work);
  work.catch(() => started.delete(key));
  return work;
}

// --- orders (the CRM's sales) --------------------------------------------------------------------

// A dispatched order takes its stock from the default godown (never below zero: what was there).
async function issueForOrder(order, session) {
  const godown = await defaultGodown(order.organizationId, session);
  const lines = [];
  for (const item of order.items || []) {
    if (!item.productId || !(Number(item.quantity) > 0)) continue;
    const kept = await Product.findOne({ _id: item.productId, organizationId: order.organizationId, deletedAt: null, stockQty: { $type: 'number' } }).select('unit units').session(session).lean();
    if (!kept) continue;
    // A line in another of the product's units (2 box, D159) is taken in its own unit; a unit it does not know counts as its own.
    const factor = item.unit && item.unit !== kept.unit ? (kept.units || []).find((u) => u.name === item.unit)?.factor || 1 : 1;
    lines.push({ productId: item.productId, godownId: godown._id, quantity: -q3(item.quantity * factor), kind: 'sale' });
  }
  const moves = await post(order.organizationId, lines, { session, allowShort: true, ref: { kind: 'order', id: order._id, number: order.number || '' }, by: { name: 'agreem360' } });
  const byProduct = new Map();
  for (const move of moves) byProduct.set(String(move.productId), q3((byProduct.get(String(move.productId)) || 0) - move.quantity));
  return [...byProduct].map(([productId, quantity]) => ({ productId, quantity, ledger: true }));
}

const OPPOSITE = {
  opening: 'adjust_out', adjust_in: 'adjust_out', adjust_out: 'adjust_in', transfer_in: 'transfer_out', transfer_out: 'transfer_in',
  sale: 'sale_return', sale_return: 'sale', receipt: 'purchase_return', purchase_return: 'receipt',
  production_in: 'production_undo', production_undo: 'production_in', consumption: 'consumption_return', consumption_return: 'consumption', // D162
  challan_out: 'challan_in', challan_in: 'challan_out',
  reconcile: 'reconcile',
};

// The reversing lines of some lines (exact undo: same godown, batch, pieces and cost). Of an out
// line that partly came back already (returnedQty, D159), only the rest — and only its pieces still out.
async function reverse(organizationId, moves, ctx, session) {
  const lines = [];
  for (const m of moves.filter((x) => !x.reversedBy && !x.reverses)) {
    let quantity = -m.quantity;
    let { serials } = m;
    if (m.quantity < 0 && m.returnedQty > EPSILON) {
      quantity = q3(-m.quantity - m.returnedQty);
      if (quantity <= EPSILON) continue;
      if (serials?.length) serials = (await StockSerial.find({ organizationId, productId: m.productId, outMoveId: m._id, status: 'out' }).select('serial').session(session).lean()).map((s) => s.serial);
    }
    lines.push({
      productId: m.productId, godownId: m.godownId, quantity, kind: OPPOSITE[m.kind], unitCostPaise: m.unitCostPaise,
      batchNo: m.batchNo, expiry: m.expiry, serials, reverses: m._id, reason: m.quantity > 0 ? 'other' : undefined, note: ctx.note || '',
    });
  }
  // Out before in: stock leaves before it comes back (a transfer undone, both sides).
  lines.sort((a, b) => a.quantity - b.quantity);
  const made = await post(organizationId, lines, { ...ctx, session });
  for (const move of made) {
    if (move.reverses) await StockMove.updateOne({ _id: move.reverses }, { $set: { reversedBy: move._id } }, { session });
  }
  return made;
}

// Part of some out lines comes back (a challan's goods, a customer's return; D159): in lines from
// the newest out line back, in the same batches and at the cost they left at, into their own godown
// (or godownId). serials: the pieces that came back (else those still out, oldest first). Each
// out line remembers how much came back (returnedQty), so nothing comes back twice. In the
// caller's transaction.
async function bringBack(organizationId, outMoves, quantity, ctx, { kind, serials = [], godownId } = {}, session) {
  let left = q3(quantity);
  const asked = new Set(serials.map((s) => String(s).trim()).filter(Boolean));
  const lines = [];
  const sorted = [...outMoves].filter((m) => m.quantity < 0 && !m.reversedBy).sort((a, b) => new Date(b.at) - new Date(a.at) || String(b._id).localeCompare(String(a._id)));
  for (const move of sorted) {
    if (left <= EPSILON) break;
    const free = q3(-move.quantity - (move.returnedQty || 0));
    if (free <= EPSILON) continue;
    let take = q3(Math.min(free, left));
    let pieces = [];
    if (move.serials?.length) {
      const out = (await StockSerial.find({ organizationId, productId: move.productId, outMoveId: move._id, status: 'out' }).sort({ createdAt: 1, _id: 1 }).select('serial').session(session).lean()).map((s) => s.serial);
      pieces = (asked.size ? out.filter((s) => asked.has(s)) : out).slice(0, Math.floor(take));
      if (asked.size && !pieces.length) continue;
      take = pieces.length;
      pieces.forEach((s) => asked.delete(s));
    }
    if (take <= EPSILON) continue;
    lines.push({
      productId: move.productId, godownId: godownId || move.godownId, quantity: take, kind, unitCostPaise: move.unitCostPaise,
      batchNo: move.batchNo, expiry: move.expiry, serials: pieces, loose: true, returnOf: move._id, note: ctx.note || '',
    });
    await StockMove.updateOne({ _id: move._id }, { $inc: { returnedQty: take } }, { session });
    left = q3(left - take);
  }
  if (left > EPSILON) {
    throw httpError(409, 'MORE_THAN_WENT_OUT', asked.size ? `Not out on this document: ${[...asked].join(', ')}.` : `Only ${q3(quantity - left)} of it went out and has not come back yet.`, [{ field: 'quantity', message: String(q3(quantity - left)) }]);
  }
  return post(organizationId, lines, { ...ctx, session });
}

// An order undone (cancelled, or back before dispatch): its stock comes back.
async function returnForOrder(order, session) {
  const moves = await StockMove.find({ organizationId: order.organizationId, 'ref.kind': 'order', 'ref.id': order._id, kind: 'sale', reversedBy: null }).session(session);
  await reverse(order.organizationId, moves, { ref: { kind: 'order', id: order._id, number: order.number || '' }, by: { name: 'agreem360' }, note: 'Order undone' }, session);
}

module.exports = {
  EPSILON, q3, averageCost, toBaseQuantity, defaultGodown, post, reverse, bringBack, checkLowStock, ensureInventory, issueForOrder, returnForOrder, OPPOSITE,
};
