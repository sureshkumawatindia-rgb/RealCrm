const crypto = require('crypto');
const mongoose = require('mongoose');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const planService = require('./planService');
const suiteService = require('./suiteService');
const authService = require('./authService');
const deletion = require('./organizationDeletionService');
const { productOf, FREE_DAYS } = require('../constants/suiteProducts');
const { KINDS } = require('../constants/erpSamples');
const { indiaDate } = require('../utils/dates');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const logger = require('../config/logger');

// agreem360 ERP's sample companies (1G; D163; docs/ERP.md section 9). An owner or admin of a company
// that may use ERP sees it filled for one of the ten kinds of business (constants/erpSamples.js) —
// stock, godowns, suppliers, customers, a purchase from order to payment, sales, production, an
// expense — in a company of its own, so nothing touches the real company's stock, books or GST
// series. They become its owner and are moved into it; it is filled through the API as a person
// would fill it (checked and numbered like anything typed). Back to their company is the usual
// company switch; deleting the sample removes it and everything in it at once.

const DAY_MS = 24 * 60 * 60 * 1000;
const FULL = 1e9; // paid in full: the counter takes what is owed

// The API, called as the member of the sample company (as services/sampleDataService.js does).
function apiCaller(req, token) {
  const base = `http://127.0.0.1:${req.socket.localPort}/api/v1`;
  return async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(method !== 'GET' && { 'Idempotency-Key': `erp-sample-${crypto.randomBytes(8).toString('hex')}` }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw httpError(502, 'SAMPLE_DATA_FAILED', `The sample stopped at ${method} ${path}: ${json.message || response.status}`);
    return json.data;
  };
}

// Everything of one kind of business, in the order a business would do it.
async function fill(call, kind) {
  const day = (n) => indiaDate(n);
  let phones = 0;
  const phone = () => `+919000020${String((phones += 1)).padStart(3, '0')}`;
  const lineOf = (P) => ([key, quantity, rate]) => ({ productId: P[key].id, quantity, ...(rate != null && { unitPricePaise: rate }) });
  const made = { products: 0, suppliers: 0, customers: 0, documents: 0 };

  await call('PATCH', '/organization', { gstin: kind.gstin, address: kind.address, city: kind.city, state: kind.state });

  // Godowns: the main one, and the kind's own.
  const godowns = await call('GET', '/erp/godowns');
  const G = { main: (godowns.find((g) => g.isDefault) || godowns[0]).id };
  for (const g of kind.godowns || []) G[g.key] = (await call('POST', '/erp/godowns', { name: g.name, code: g.code })).id;

  // Products, their stock settings and opening stock.
  const P = {};
  for (const p of kind.products) {
    const product = await call('POST', '/products', { name: p.name, unit: p.unit, hsnSac: p.hsnSac, gstRatePct: p.gst, pricePaise: p.sell || 0 });
    P[p.key] = { ...p, id: product.id };
    made.products += 1;
    const settings = {
      ...(p.buy != null && { purchasePricePaise: p.buy }), ...(p.reorder != null && { reorderLevel: p.reorder }), ...(p.tracking && { tracking: p.tracking }),
      ...(p.units && { units: p.units }), ...(p.barcode && { barcode: p.barcode }),
    };
    if (Object.keys(settings).length) await call('PATCH', `/erp/stock/${product.id}`, settings);
    const base = { productId: product.id, godownId: G[p.godown || 'main'], unitCostPaise: p.buy ?? null };
    if (p.batches) {
      for (const [batchNo, days, quantity] of p.batches) await call('POST', '/erp/stock/opening', { ...base, quantity, batchNo, expiry: day(days) });
    } else if (p.serials) {
      await call('POST', '/erp/stock/opening', { ...base, quantity: p.serials.length, serials: p.serials });
    } else if (p.opening) {
      await call('POST', '/erp/stock/opening', { ...base, quantity: p.opening });
    }
  }

  // Suppliers and customers.
  const S = {};
  for (const s of kind.suppliers || []) {
    S[s.key] = (await call('POST', '/erp/suppliers', { name: s.name, gstin: s.gstin, phone: phone(), city: s.city, creditDays: s.creditDays })).id;
    made.suppliers += 1;
  }
  const C = {};
  for (const c of kind.customers || []) {
    C[c.key] = (await call('POST', '/contacts', { name: c.name, ...(c.company && { company: c.company }), phone: phone(), ...(c.gstin && { gstin: c.gstin }), city: c.city })).id;
    made.customers += 1;
  }
  if (kind.priceList) {
    const list = await call('POST', '/erp/price-lists', { name: kind.priceList.name, discountPct: kind.priceList.discountPct });
    for (const key of kind.priceList.customers) await call('POST', `/erp/price-lists/${list.id}/customers`, { contactId: C[key], on: true });
  }

  // Stock moved to a shop, a site or a machine shop.
  for (const move of kind.transfers || []) {
    await call('POST', '/erp/stock/transfer', { fromGodownId: G.main, toGodownId: G[move.to], lines: move.items.map(([key, quantity]) => ({ productId: P[key].id, quantity })) });
  }

  // A purchase from order to payment, and an order sent that is still to come.
  if (kind.purchase) {
    const buy = kind.purchase;
    const godownId = G[buy.godown || 'main'];
    const order = await call('POST', '/erp/purchase-orders', { supplierId: S[buy.supplier], godownId, items: buy.items.map(lineOf(P)) });
    await call('POST', `/erp/purchase-orders/${order.id}/send`, { lang: 'en' });
    const receipt = await call('POST', '/erp/goods-receipts', {
      purchaseOrderId: order.id, godownId, supplierChallan: `DC-${buy.billNo.split('/').pop()}`,
      items: order.items.map((line, index) => {
        const extra = buy.items[index][3];
        return { productId: line.productId, poLineId: line.id, quantity: line.quantity, ...(extra && { batchNo: extra.batchNo, expiry: day(extra.days) }) };
      }),
    });
    const bill = await call('POST', '/erp/purchase-bills', {
      supplierId: S[buy.supplier], supplierInvoiceNo: buy.billNo, billDate: day(0), purchaseOrderId: order.id, goodsReceiptIds: [receipt.id], items: buy.items.map(lineOf(P)),
    });
    const amountPaise = buy.pay === 'half' ? Math.round(bill.payablePaise / 2) : bill.payablePaise;
    await call('POST', '/erp/supplier-payments', { supplierId: S[buy.supplier], amountPaise, mode: buy.mode || 'bank', reference: `UTR${String(amountPaise).slice(-6)}`, billIds: [bill.id] });
    made.documents += 4;
  }
  if (kind.openOrder) {
    const order = await call('POST', '/erp/purchase-orders', { supplierId: S[kind.openOrder.supplier], expectedDate: day(5), items: kind.openOrder.items.map(lineOf(P)) });
    await call('POST', `/erp/purchase-orders/${order.id}/send`, { lang: 'en' });
    made.documents += 1;
  }

  // Bills of materials, and production: finished (the raw material issued as it finishes) and planned.
  const boms = kind.boms || (kind.bom ? [kind.bom] : []);
  for (const b of boms) {
    await call('POST', '/erp/boms', {
      productId: P[b.make].id, name: 'Standard', outputQty: b.outputQty, items: b.items.map(([key, quantity]) => ({ productId: P[key].id, quantity })),
      scrap: (b.scrap || []).map(([key, quantity]) => ({ productId: P[key].id, quantity })), otherCosts: (b.other || []).map(([name, amountPaise]) => ({ name, amountPaise })),
    });
  }
  for (const run of kind.production || []) {
    const product = P[run.make || boms[0].make];
    const order = await call('POST', '/erp/production', {
      productId: product.id, quantity: run.quantity, materialGodownId: G[run.from || 'main'], outputGodownId: G[run.into || run.from || 'main'],
    });
    if (run.finish) {
      await call('POST', `/erp/production/${order.id}/finish`, {
        madeQty: run.quantity,
        ...(product.tracking === 'batch' && { batchNo: `${run.batch || 'B'}-${day(0).replace(/-/g, '').slice(2)}`, expiry: day(run.days || 180) }),
        ...(product.tracking === 'serial' && { serials: Array.from({ length: run.quantity }, (_, i) => `${run.serialPrefix || 'SR-'}${String(i + 1).padStart(2, '0')}`) }),
      });
    }
    made.documents += 1;
  }

  // Sales: counter bills (a walk-in customer, or a business with its GSTIN), and a delivery challan.
  for (const sale of kind.sales || []) {
    await call('POST', '/erp/counter', {
      ...(sale.customer && { customer: { contactId: C[sale.customer] } }), godownId: G[sale.godown || 'main'],
      items: sale.items.map(([key, quantity]) => ({ productId: P[key].id, quantity })),
      ...(sale.pay && { payment: { method: sale.pay, amountPaise: FULL, ...(sale.pay !== 'cash' && { reference: `REF${phones}${made.documents}` }) } }),
    });
    made.documents += 1;
  }
  if (kind.challan) {
    const ch = kind.challan;
    await call('POST', '/erp/challans', {
      ...(ch.customer ? { contactId: C[ch.customer] } : { party: { name: ch.party, city: kind.city } }), purpose: ch.purpose, godownId: G[ch.godown || 'main'],
      items: ch.items.map(([key, quantity]) => ({ productId: P[key].id, quantity })),
    });
    made.documents += 1;
  }

  // An expense of the month, paid from the bank.
  if (kind.expense) {
    const { ledgers } = await call('GET', '/erp/books/ledgers');
    const ledger = (name) => ledgers.find((l) => l.name === name)?.id;
    if (ledger(kind.expense.ledger) && ledger('Bank')) {
      await call('POST', '/erp/books/expenses', { ledgerId: ledger(kind.expense.ledger), paidFromId: ledger('Bank'), amountPaise: kind.expense.amount, gstRatePct: kind.expense.gst, narration: kind.expense.narration });
      made.documents += 1;
    }
  }
  return made;
}

const kindOrThrow = (id) => {
  const kind = KINDS[id];
  if (!kind) throw httpError(422, 'UNKNOWN_KIND', 'Choose a kind of business.', [{ field: 'kind', message: 'unknown' }]);
  return kind;
};

// Removes a sample company and everything in it (as a company deleted after its waiting period).
async function purgeSample(organizationId) {
  await Organization.updateOne({ _id: organizationId, sample: { $exists: true } }, { $set: { 'deletion.requestedAt': new Date(), 'deletion.scheduledFor': new Date(Date.now() - 1000) } });
  return deletion.purge(organizationId);
}

// POST /suite/erp/sample — owners and admins: a sample company of a kind of business; they are
// moved into it. Their sample of the same kind is opened again rather than made twice.
async function create(req, { kind: kindId }) {
  const kind = kindOrThrow(kindId);
  const organization = await Organization.findById(req.tenant.organizationId).select('name suite sample');
  if (!organization) throw httpError(404, 'NOT_FOUND', 'Company not found');
  if (organization.sample?.from) throw httpError(409, 'SAMPLE_IN_SAMPLE', 'This is a sample company already: go back to your company to make another.');
  const erp = productOf('erp');
  if (!suiteService.usable(organization, erp)) throw httpError(403, 'EARLY_ACCESS_ONLY', `${erp.short} is in early access. Ask agreem360 support to try it.`);

  const existing = await Organization.find({ 'sample.from': organization._id, 'sample.createdById': req.user._id }).select('name sample');
  const same = existing.find((o) => o.sample.kind === kindId);
  if (same && await OrganizationMember.exists({ organizationId: same._id, userId: req.user._id, status: 'active' })) {
    return { ...(await authService.switchOrganization(req, same._id)), organizationName: same.name, kind: kindId, existing: true };
  }
  if (existing.length) {
    throw httpError(409, 'SAMPLE_EXISTS', `You have a sample company already (${existing[0].name}): open it and delete it to make another.`, [{ field: 'organizationId', message: String(existing[0]._id) }]);
  }

  const now = new Date();
  let sample;
  await mongoose.connection.transaction(async (session) => {
    [sample] = await Organization.create([{
      name: `${kind.company} (sample)`, ownerId: req.user._id, ...planService.trialFields(now),
      suite: { early: erp.status === 'beta' ? ['erp'] : [], apps: [{ id: 'erp', on: true, since: now, freeUntil: new Date(now.getTime() + FREE_DAYS * DAY_MS), by: req.user.email || '' }] },
      sample: { from: organization._id, kind: kindId, createdById: req.user._id, at: now },
    }], { session });
    await OrganizationMember.create([{ organizationId: sample._id, userId: req.user._id, role: 'owner' }], { session });
  });
  const switched = await authService.switchOrganization(req, sample._id);
  let made;
  try {
    made = await fill(apiCaller(req, switched.token), kind);
  } catch (error) {
    // Back to their company, and nothing half-made stays.
    logger.warn(`ERP sample ${kindId} for ${organization._id} stopped: ${error.message}`);
    await authService.switchOrganization(req, organization._id).catch(() => {});
    await purgeSample(sample._id).catch((purgeError) => logger.error(`Removing a failed sample company ${sample._id}: ${purgeError.message}`));
    throw error;
  }
  await audit(req, { action: 'erp.sample_made', entityType: 'Organization', entityId: organization._id, changes: { kind: kindId, sample: String(sample._id) } });
  return { ...switched, organizationName: sample.name, kind: kindId, made };
}

// POST /suite/erp/sample/delete — in a sample company, its owner: back to the company it came from
// (else another of theirs), and the sample is removed with everything in it.
async function remove(req) {
  const sample = await Organization.findById(req.tenant.organizationId).select('name sample');
  if (!sample?.sample?.from) throw httpError(409, 'NOT_SAMPLE', 'Only a sample company is deleted here; a real company is deleted in Settings.');
  const others = await OrganizationMember.find({ userId: req.user._id, status: 'active', organizationId: { $ne: sample._id } }).select('organizationId');
  const back = others.find((m) => String(m.organizationId) === String(sample.sample.from)) || others[0];
  if (!back) throw httpError(409, 'NO_OTHER_COMPANY', 'You have no other company to go back to.');
  const switched = await authService.switchOrganization(req, back.organizationId);
  const result = await purgeSample(sample._id);
  await audit(req, { action: 'erp.sample_deleted', entityType: 'Organization', entityId: back.organizationId, changes: { sample: String(sample._id), kind: sample.sample.kind, records: result?.documents || 0 } });
  return switched;
}

// What /auth/me says of a sample company: its kind and the company it came from.
async function describe(organization) {
  if (!organization?.sample?.from) return null;
  const from = await Organization.findById(organization.sample.from).select('name').lean();
  return { kind: organization.sample.kind, fromId: organization.sample.from, fromName: from?.name || '' };
}

module.exports = { create, remove, describe, fill, purgeSample };
