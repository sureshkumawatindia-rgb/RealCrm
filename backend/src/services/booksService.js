const mongoose = require('mongoose');
const AccountLedger = require('../models/AccountLedger');
const Voucher = require('../models/Voucher');
const BooksState = require('../models/BooksState');
const BankStatementLine = require('../models/BankStatementLine');
const TaxInvoice = require('../models/TaxInvoice');
const PaymentReceipt = require('../models/PaymentReceipt');
const PurchaseBill = require('../models/PurchaseBill');
const SupplierPayment = require('../models/SupplierPayment');
const Supplier = require('../models/Supplier');
const Contact = require('../models/Contact');
const Organization = require('../models/Organization');
const { GROUPS, GROUP_KEYS, natureOf, groupName, primaryOf, SYSTEM_LEDGERS, STARTER_LEDGERS } = require('../constants/accountGroups');
const tally = require('./tallyService');
const { nextSequence } = require('../utils/counter');
const { financialYear } = require('../utils/money');
const { indiaDate } = require('../utils/dates');
const logger = require('../config/logger');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Accounts (Phase 1E of docs/SUITE_10_PHASES_PLAN.md; D160; docs/ERP.md section 7).
// The books in double entry, in Tally's groups. Every document posts its own voucher, kept in step
// with it whenever the books are opened (syncBooks catches up with what changed since the last
// time): a tax invoice (Sales), a credit note, a payment receipt (Receipt), a purchase bill
// (Purchase), a debit note and a payment to a supplier (Payment). Journals, contras, payments and
// receipts (an expense is a payment) are entered by hand. A ledger's balance is its opening plus
// its vouchers' debits less their credits: debit +, credit −.

const DAY_MS = 24 * 60 * 60 * 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const orgOf = (req) => req.tenant.organizationId;
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indiaStart = (day) => new Date(`${day}T00:00:00+05:30`);
const dayToDate = (day) => new Date(`${day}T12:00:00+05:30`);
const isDuplicate = (error) => error?.code === 11000;
// Vouchers in book order: by their day in India, then as they were made.
const bookOrder = (a, b) => indiaDate(0, new Date(a.date)).localeCompare(indiaDate(0, new Date(b.date))) || new Date(a.createdAt) - new Date(b.createdAt) || String(a._id).localeCompare(String(b._id));
const ANY_CONTACT = { $or: [{ deletedAt: null }, { deletedAt: { $ne: null } }] }; // deleted ones too

// --- the ledgers ---------------------------------------------------------------------------------------

// A ledger name no other ledger of the company has (Tally keeps names unique): "Name", "Name (2)" …
async function uniqueName(organizationId, wanted, exceptId) {
  const base = String(wanted || 'Ledger').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Ledger';
  for (let n = 1; n < 50; n += 1) {
    const name = n === 1 ? base : `${base} (${n})`;
    const taken = await AccountLedger.exists({ organizationId, name: new RegExp(`^${escapeRegex(name)}$`, 'i'), ...(exceptId && { _id: { $ne: exceptId } }) });
    if (!taken) return name;
  }
  return `${base} (${Date.now()})`;
}

// The company's own ledgers (cash, bank, sales, the GST ledgers …), named as its Tally settings say;
// on the very first time also the everyday expense and income ledgers.
async function ensureLedgers(organizationId) {
  const existing = await AccountLedger.find({ organizationId, systemKey: { $type: 'string' } }).select('systemKey').lean();
  const have = new Set(existing.map((l) => l.systemKey));
  if (have.size === Object.keys(SYSTEM_LEDGERS).length) return;
  const organization = await Organization.findById(organizationId).select('settings.tally').lean();
  const names = tally.settingsOf(organization).ledgers;
  const first = !(await AccountLedger.exists({ organizationId }));
  for (const [key, def] of Object.entries(SYSTEM_LEDGERS)) {
    if (have.has(key)) continue;
    try {
      const name = await uniqueName(organizationId, def.tally ? names[def.tally] : def.name);
      await AccountLedger.create({ organizationId, systemKey: key, name, group: def.group });
    } catch (error) {
      if (!isDuplicate(error)) throw error; // made at the same moment elsewhere
    }
  }
  if (first) {
    for (const [name, group] of STARTER_LEDGERS) {
      if (!(await AccountLedger.exists({ organizationId, name }))) await AccountLedger.create({ organizationId, name, group }).catch((error) => { if (!isDuplicate(error)) throw error; });
    }
  }
}

async function systemLedgers(organizationId) {
  const ledgers = await AccountLedger.find({ organizationId, systemKey: { $type: 'string' } }).lean();
  const byKey = Object.fromEntries(ledgers.map((l) => [l.systemKey, l]));
  return byKey;
}

// A customer's ledger (Sundry Debtors), made from the CRM contact the first time; one without a
// contact (a walk-in customer) posts to "Walk-in Customers".
async function customerLedger(organizationId, contactId, party, system) {
  if (!contactId) return system.walk_in;
  const found = await AccountLedger.findOne({ organizationId, 'party.contactId': contactId }).lean();
  if (found) return found;
  const contact = await Contact.findOne({ _id: contactId, organizationId, ...ANY_CONTACT }).select('name company gstin stateCode').lean();
  const name = await uniqueName(organizationId, contact?.company || contact?.name || party?.company || party?.name || 'Customer');
  try {
    return (await AccountLedger.create({
      organizationId, name, group: 'sundry_debtors', party: { kind: 'customer', contactId }, gstin: contact?.gstin || party?.gstin || '', stateCode: contact?.stateCode || party?.stateCode || '',
    })).toObject();
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    return AccountLedger.findOne({ organizationId, 'party.contactId': contactId }).lean();
  }
}

// A supplier's ledger (Sundry Creditors), with what was owed to it when the books began.
async function supplierLedger(organizationId, supplierId, snapshot) {
  const found = await AccountLedger.findOne({ organizationId, 'party.supplierId': supplierId }).lean();
  if (found) return found;
  const supplier = await Supplier.findOne({ _id: supplierId, organizationId }).select('name gstin stateCode openingBalancePaise').lean();
  const name = await uniqueName(organizationId, supplier?.name || snapshot?.name || 'Supplier');
  try {
    return (await AccountLedger.create({
      organizationId, name, group: 'sundry_creditors', party: { kind: 'supplier', supplierId }, gstin: supplier?.gstin || snapshot?.gstin || '',
      stateCode: supplier?.stateCode || snapshot?.stateCode || '', openingPaise: -Math.round(supplier?.openingBalancePaise || 0),
    })).toObject();
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    return AccountLedger.findOne({ organizationId, 'party.supplierId': supplierId }).lean();
  }
}

// --- what each document posts ---------------------------------------------------------------------------

// A line on its side; a negative amount goes on the other side; nothing for zero.
function side(ledger, paise, which, extra = {}) {
  const amount = Math.round(paise || 0);
  if (!amount) return null;
  const debit = (which === 'dr') === (amount > 0);
  return { ledgerId: ledger._id, debitPaise: debit ? Math.abs(amount) : 0, creditPaise: debit ? 0 : Math.abs(amount), ...extra };
}

// The lines of a document's voucher (they always balance: a paisa off goes to Round Off).
function balanced(lines, roundOff, what) {
  const kept = lines.filter(Boolean);
  const diff = kept.reduce((sum, l) => sum + l.debitPaise - l.creditPaise, 0);
  if (diff) {
    logger.warn(`Books: ${what} was ${diff} paise out of balance; put to Round Off`);
    kept.push(side(roundOff, -diff, 'dr'));
  }
  return kept;
}

const cashOrBank = (system, method) => (method === 'cash' ? system.cash : system.bank);

async function voucherForInvoice(doc, system) {
  const t = doc.totals || {};
  const party = await customerLedger(doc.organizationId, doc.contactId, doc.billTo, system);
  const credit = doc.kind === 'credit_note';
  const which = credit ? 'dr' : 'cr'; // a credit note takes the sale back
  const lines = balanced([
    side(party, t.grandTotalPaise, credit ? 'cr' : 'dr', credit ? { billId: doc.invoiceId, billNumber: doc.invoiceNumber || '' } : { billId: doc._id, billNumber: doc.number }),
    side(credit ? system.sales_returns : system.sales, t.taxablePaise, which),
    side(system.output_cgst, t.cgstPaise, which),
    side(system.output_sgst, t.sgstPaise, which),
    side(system.output_igst, t.igstPaise, which),
    side(system.round_off, t.roundOffPaise, which),
  ], system.round_off, `${doc.kind} ${doc.number}`);
  return {
    type: credit ? 'credit_note' : 'sales', number: doc.number, date: doc.invoiceDate, lines, partyLedgerId: party._id,
    narration: credit ? `Against ${doc.invoiceNumber}${doc.reason ? `: ${doc.reason}` : ''}` : `Order ${doc.orderNumber || ''}`.trim(),
    reference: credit ? doc.invoiceNumber || '' : doc.orderNumber || '',
    source: { kind: credit ? 'credit_note' : 'invoice', id: doc._id, number: doc.number }, live: true,
  };
}

async function voucherForReceipt(receipt, system) {
  const party = await customerLedger(receipt.organizationId, receipt.contactId, receipt.receivedFrom, system);
  const lines = balanced([
    side(cashOrBank(system, receipt.method), receipt.amountPaise, 'dr'),
    side(party, receipt.amountPaise, 'cr', receipt.invoiceId ? { billId: receipt.invoiceId, billNumber: receipt.invoiceNumber || '' } : {}),
  ], system.round_off, `receipt ${receipt.number}`);
  return {
    type: 'receipt', number: receipt.number, date: receipt.receiptDate, lines, partyLedgerId: party._id,
    narration: [`Order ${receipt.orderNumber}`, receipt.method].filter(Boolean).join(' · '), reference: receipt.reference || '',
    source: { kind: 'receipt', id: receipt._id, number: receipt.number }, live: receipt.status === 'issued',
  };
}

async function voucherForPurchase(doc, system) {
  const t = doc.totals || {};
  const party = await supplierLedger(doc.organizationId, doc.supplierId, doc.supplier);
  const note = doc.kind === 'debit_note';
  const itc = doc.itcEligible !== false;
  const rcm = Boolean(doc.reverseCharge);
  const tax = (t.cgstPaise || 0) + (t.sgstPaise || 0) + (t.igstPaise || 0);
  const which = note ? 'cr' : 'dr'; // a debit note sends the purchase back
  const lines = balanced([
    side(note ? system.purchase_returns : system.purchase, (t.taxablePaise || 0) + (itc ? 0 : tax), which),
    ...(itc ? [side(system.input_cgst, t.cgstPaise, which), side(system.input_sgst, t.sgstPaise, which), side(system.input_igst, t.igstPaise, which)] : []),
    side(party, doc.payablePaise, note ? 'dr' : 'cr', note ? { billId: doc.billId, billNumber: doc.billNumber || '' } : { billId: doc._id, billNumber: doc.number }),
    ...(rcm ? [side(system.rcm_payable, tax, note ? 'dr' : 'cr')] : []),
    side(system.round_off, t.roundOffPaise, which),
  ], system.round_off, `${doc.kind} ${doc.number}`);
  return {
    type: note ? 'debit_note' : 'purchase', number: doc.number, date: doc.billDate, lines, partyLedgerId: party._id,
    narration: note ? [doc.billNumber && `Against ${doc.billNumber}`, doc.reason].filter(Boolean).join(': ') : `Bill ${doc.supplierInvoiceNo || ''}`.trim(),
    reference: note ? doc.billNumber || '' : doc.supplierInvoiceNo || '',
    source: { kind: note ? 'debit_note' : 'purchase_bill', id: doc._id, number: doc.number }, live: doc.status !== 'cancelled',
  };
}

async function voucherForSupplierPayment(payment, system) {
  const party = await supplierLedger(payment.organizationId, payment.supplierId, { name: payment.supplierName });
  const lines = balanced([
    side(party, payment.amountPaise, 'dr'),
    side(cashOrBank(system, payment.mode), payment.amountPaise, 'cr'),
  ], system.round_off, `payment ${payment.number}`);
  return {
    type: 'payment', number: payment.number, date: payment.paidAt, lines, partyLedgerId: party._id,
    narration: (payment.allocations || []).map((a) => (a.opening ? 'Opening balance' : a.billNumber)).filter(Boolean).join(', ') || 'Advance',
    reference: payment.reference || '', source: { kind: 'supplier_payment', id: payment._id, number: payment.number }, live: payment.status === 'done',
  };
}

const sameLines = (a, b) => JSON.stringify(a.map((l) => [String(l.ledgerId), l.debitPaise, l.creditPaise, String(l.billId || '')]))
  === JSON.stringify(b.map((l) => [String(l.ledgerId), l.debitPaise, l.creditPaise, String(l.billId || '')]));

// A document's voucher made, brought up to date, or cancelled with it.
async function postVoucher(organizationId, wanted) {
  const filter = { organizationId, 'source.kind': wanted.source.kind, 'source.id': wanted.source.id };
  const existing = await Voucher.findOne(filter);
  const total = wanted.lines.reduce((sum, l) => sum + l.debitPaise, 0);
  if (!existing) {
    if (!wanted.live || !wanted.lines.length) return;
    try {
      await Voucher.create({
        organizationId, type: wanted.type, number: wanted.number, financialYear: financialYear(wanted.date), date: wanted.date, lines: wanted.lines,
        totalPaise: total, partyLedgerId: wanted.partyLedgerId, narration: wanted.narration.slice(0, 500), reference: String(wanted.reference || '').slice(0, 80),
        source: wanted.source, status: 'posted', createdByName: 'agreem360',
      });
    } catch (error) {
      if (!isDuplicate(error)) throw error; // posted at the same moment elsewhere
    }
    return;
  }
  if (!wanted.live) {
    if (existing.status !== 'cancelled') {
      existing.status = 'cancelled';
      existing.cancelledAt = new Date();
      existing.cancelReason = 'The document was cancelled';
      await existing.save();
      await BankStatementLine.updateMany({ organizationId, voucherId: existing._id }, { $set: { status: 'open' }, $unset: { voucherId: 1, voucherLineId: 1, matchedAt: 1 } });
    }
    return;
  }
  const changed = existing.status !== 'posted' || existing.date.getTime() !== new Date(wanted.date).getTime() || existing.number !== wanted.number || !sameLines(existing.lines, wanted.lines);
  if (!changed) return;
  Object.assign(existing, {
    type: wanted.type, number: wanted.number, financialYear: financialYear(wanted.date), date: wanted.date, lines: wanted.lines, totalPaise: total,
    partyLedgerId: wanted.partyLedgerId, narration: wanted.narration.slice(0, 500), reference: String(wanted.reference || '').slice(0, 80), status: 'posted',
  });
  existing.cancelledAt = undefined;
  existing.cancelReason = '';
  await existing.save();
}

// --- catching up -------------------------------------------------------------------------------------------

const running = new Map();
const SAFETY_MS = 10 * 1000; // a document saved while the last catch-up ran is looked at again

async function catchUp(organizationId) {
  await ensureLedgers(organizationId);
  const system = await systemLedgers(organizationId);
  const state = await BooksState.findOne({ organizationId }).lean();
  const startedAt = new Date();
  const changed = state?.syncedFrom ? { updatedAt: { $gte: new Date(state.syncedFrom.getTime() - SAFETY_MS) } } : {};
  const scope = { organizationId, ...changed };
  let posted = 0;
  for await (const doc of TaxInvoice.find(scope).sort({ invoiceDate: 1, _id: 1 }).lean().cursor()) {
    await postVoucher(organizationId, await voucherForInvoice(doc, system));
    posted += 1;
  }
  for await (const receipt of PaymentReceipt.find(scope).sort({ receiptDate: 1, _id: 1 }).lean().cursor()) {
    await postVoucher(organizationId, await voucherForReceipt(receipt, system));
    posted += 1;
  }
  for await (const doc of PurchaseBill.find(scope).sort({ billDate: 1, _id: 1 }).lean().cursor()) {
    await postVoucher(organizationId, await voucherForPurchase(doc, system));
    posted += 1;
  }
  for await (const payment of SupplierPayment.find(scope).sort({ paidAt: 1, _id: 1 }).lean().cursor()) {
    await postVoucher(organizationId, await voucherForSupplierPayment(payment, system));
    posted += 1;
  }
  // A supplier's opening balance follows the supplier.
  for await (const supplier of Supplier.find(scope).select('openingBalancePaise').lean().cursor()) {
    await AccountLedger.updateOne({ organizationId, 'party.supplierId': supplier._id }, { $set: { openingPaise: -Math.round(supplier.openingBalancePaise || 0) } });
  }
  await BooksState.updateOne({ organizationId }, { $set: { syncedFrom: startedAt, lastSyncAt: new Date() } }, { upsert: true });
  return posted;
}

// The books caught up with the documents (once at a time per company).
function syncBooks(organizationId) {
  const key = String(organizationId);
  if (running.has(key)) return running.get(key);
  const work = catchUp(oid(organizationId)).finally(() => running.delete(key));
  running.set(key, work);
  return work;
}

// --- ledgers (the chart of accounts) ---------------------------------------------------------------------------

function serializeLedger(l, balance = null) {
  return {
    id: l._id, name: l.name, group: l.group, groupName: groupName(l.group), nature: natureOf(l.group), primaryGroup: primaryOf(l.group)?.key || l.group,
    systemKey: l.systemKey || null, party: l.party?.kind ? { kind: l.party.kind, contactId: l.party.contactId || null, supplierId: l.party.supplierId || null } : null,
    gstin: l.gstin || '', stateCode: l.stateCode || '', openingPaise: l.openingPaise || 0, bank: l.bank || {}, notes: l.notes || '', active: l.active !== false,
    ...(balance !== null && { balancePaise: balance }),
  };
}

async function ledgerOf(req, id) {
  const ledger = mongoose.isValidObjectId(id) ? await AccountLedger.findOne({ _id: id, organizationId: orgOf(req) }) : null;
  if (!ledger) throw httpError(404, 'NOT_FOUND', 'Ledger not found');
  return ledger;
}

// Each ledger's movement (debits less credits) of posted vouchers before a moment, and from another.
async function movements(organizationId, { before, from } = {}) {
  const match = { organizationId: oid(organizationId), status: 'posted', ...(before && { date: { $lt: before } }) };
  const rows = await Voucher.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    { $group: { _id: { ledger: '$lines.ledgerId', inRange: from ? { $gte: ['$date', from] } : { $literal: false } }, dr: { $sum: '$lines.debitPaise' }, cr: { $sum: '$lines.creditPaise' } } },
  ]);
  const out = new Map();
  for (const row of rows) {
    const key = String(row._id.ledger);
    const entry = out.get(key) || { before: 0, dr: 0, cr: 0 };
    if (row._id.inRange) {
      entry.dr += row.dr;
      entry.cr += row.cr;
    } else entry.before += row.dr - row.cr;
    out.set(key, entry);
  }
  return out;
}

// GET /erp/books/ledgers — the chart of accounts with each ledger's balance today.
async function listLedgers(req, { q = '', group, active = 'true' } = {}) {
  await syncBooks(orgOf(req));
  const filter = { organizationId: orgOf(req) };
  if (active !== 'all') filter.active = active !== 'false';
  if (group) filter.group = group;
  if (q) filter.name = new RegExp(escapeRegex(q), 'i');
  const [ledgers, moved] = await Promise.all([AccountLedger.find(filter).sort({ group: 1, name: 1 }).lean(), movements(orgOf(req))]);
  return {
    groups: GROUPS.map((g) => ({ key: g.key, name: g.name, parent: g.parent || null, nature: natureOf(g.key) })),
    ledgers: ledgers.map((l) => serializeLedger(l, (l.openingPaise || 0) + (moved.get(String(l._id))?.before || 0))),
  };
}

const LEDGER_FIELDS = ['name', 'group', 'openingPaise', 'gstin', 'notes'];

// POST /erp/books/ledgers
async function createLedger(req, body) {
  const organizationId = orgOf(req);
  await ensureLedgers(organizationId);
  const name = String(body.name || '').trim();
  if (await AccountLedger.exists({ organizationId, name: new RegExp(`^${escapeRegex(name)}$`, 'i') })) {
    throw httpError(409, 'LEDGER_EXISTS', `There is already a ledger called ${name}.`, [{ field: 'name', message: 'taken' }]);
  }
  const ledger = await AccountLedger.create({
    organizationId, name, group: body.group, openingPaise: body.openingPaise || 0, gstin: body.gstin || '', notes: body.notes || '',
    ...(body.bank && { bank: body.bank }),
  });
  await audit(req, { action: 'ledger.created', entityType: 'AccountLedger', entityId: ledger._id, changes: { name, group: body.group } });
  return serializeLedger(ledger.toObject(), ledger.openingPaise || 0);
}

// PATCH /erp/books/ledgers/:id — a company ledger's details; the company's own and parties' keep their group.
async function updateLedger(req, id, body) {
  const ledger = await ledgerOf(req, id);
  if (body.name !== undefined) {
    const name = body.name.trim();
    if (await AccountLedger.exists({ organizationId: orgOf(req), _id: { $ne: ledger._id }, name: new RegExp(`^${escapeRegex(name)}$`, 'i') })) {
      throw httpError(409, 'LEDGER_EXISTS', `There is already a ledger called ${name}.`, [{ field: 'name', message: 'taken' }]);
    }
    ledger.name = name;
  }
  if (body.group !== undefined && body.group !== ledger.group) {
    if (ledger.systemKey || ledger.party?.kind) throw httpError(409, 'LEDGER_FIXED', 'This ledger stays in its group: the documents post to it.');
    ledger.group = body.group;
  }
  for (const key of LEDGER_FIELDS.filter((k) => !['name', 'group'].includes(k))) if (body[key] !== undefined) ledger[key] = body[key];
  if (ledger.party?.kind === 'supplier' && body.openingPaise !== undefined) throw httpError(409, 'OPENING_FROM_SUPPLIER', 'A supplier\'s opening balance is kept on the supplier (Suppliers).');
  if (body.bank) ledger.bank = { ...ledger.bank, ...body.bank };
  if (body.active !== undefined) {
    if (ledger.systemKey && body.active === false) throw httpError(409, 'LEDGER_FIXED', 'The company\'s own ledgers stay.');
    ledger.active = body.active;
  }
  await ledger.save();
  await audit(req, { action: 'ledger.updated', entityType: 'AccountLedger', entityId: ledger._id, changes: Object.keys(body) });
  const moved = await movements(orgOf(req));
  return serializeLedger(ledger.toObject(), (ledger.openingPaise || 0) + (moved.get(String(ledger._id))?.before || 0));
}

const TYPE_TEXT = { sales: 'Sales', credit_note: 'Credit Note', receipt: 'Receipt', purchase: 'Purchase', debit_note: 'Debit Note', payment: 'Payment', journal: 'Journal', contra: 'Contra' };

// GET /erp/books/ledgers/:id/statement — the ledger's lines of a period with the running balance (the
// cash book and bank book are those of cash and bank ledgers).
async function statement(req, id, { from, to } = {}) {
  await syncBooks(orgOf(req));
  const ledger = await ledgerOf(req, id);
  const start = from ? indiaStart(from) : null;
  const end = new Date(indiaStart(to || indiaDate(0)).getTime() + DAY_MS);
  const vouchers = (await Voucher.find({ organizationId: orgOf(req), status: 'posted', 'lines.ledgerId': ledger._id, date: { $lt: end } }).lean()).sort(bookOrder);
  const others = new Set();
  for (const v of vouchers) for (const l of v.lines) others.add(String(l.ledgerId));
  const names = new Map((await AccountLedger.find({ _id: { $in: [...others] } }).select('name').lean()).map((l) => [String(l._id), l.name]));
  let balance = ledger.openingPaise || 0;
  let opening = balance;
  const rows = [];
  for (const v of vouchers) {
    const mine = v.lines.filter((l) => String(l.ledgerId) === String(ledger._id));
    const dr = mine.reduce((sum, l) => sum + l.debitPaise, 0);
    const cr = mine.reduce((sum, l) => sum + l.creditPaise, 0);
    balance += dr - cr;
    if (start && v.date < start) {
      opening = balance;
      continue;
    }
    const against = [...new Set(v.lines.filter((l) => String(l.ledgerId) !== String(ledger._id) && (dr ? l.creditPaise : l.debitPaise)).map((l) => names.get(String(l.ledgerId))))].filter(Boolean);
    rows.push({
      voucherId: v._id, date: v.date, type: v.type, typeText: TYPE_TEXT[v.type], number: v.number, particulars: against.join(', '), narration: v.narration || '',
      debitPaise: dr, creditPaise: cr, balancePaise: balance, source: v.source,
    });
  }
  return { ledger: serializeLedger(ledger.toObject()), openingPaise: opening, rows, closingPaise: balance, debitPaise: rows.reduce((s, r) => s + r.debitPaise, 0), creditPaise: rows.reduce((s, r) => s + r.creditPaise, 0) };
}

// --- vouchers -----------------------------------------------------------------------------------------------

const PREFIX = Object.freeze({ journal: 'JV', contra: 'CV', payment: 'PV', receipt: 'RV' });
const isCashOrBank = (ledger) => ['cash_in_hand', 'bank_accounts', 'bank_od'].includes(ledger.group);

async function serializeVoucher(v, names = null) {
  const map = names || new Map((await AccountLedger.find({ _id: { $in: v.lines.map((l) => l.ledgerId) } }).select('name group').lean()).map((l) => [String(l._id), l]));
  return {
    id: v._id, type: v.type, typeText: TYPE_TEXT[v.type], number: v.number, date: v.date, narration: v.narration || '', reference: v.reference || '',
    totalPaise: v.totalPaise || 0, status: v.status, cancelledAt: v.cancelledAt || null, cancelReason: v.cancelReason || '', source: v.source || { kind: 'manual' },
    manual: (v.source?.kind || 'manual') === 'manual', createdByName: v.createdByName || '',
    lines: v.lines.map((l) => ({ id: l._id, ledgerId: l.ledgerId, ledger: map.get(String(l.ledgerId))?.name || '', debitPaise: l.debitPaise, creditPaise: l.creditPaise, billNumber: l.billNumber || '', note: l.note || '' })),
  };
}

async function voucherOf(req, id) {
  const voucher = mongoose.isValidObjectId(id) ? await Voucher.findOne({ _id: id, organizationId: orgOf(req) }) : null;
  if (!voucher) throw httpError(404, 'NOT_FOUND', 'Voucher not found');
  return voucher;
}

// The lines of an entered voucher, checked: each on one side, debits equal to credits, ledgers of
// the company; a payment pays out of cash or bank, a receipt comes into it, a contra is between them.
async function checkedLines(req, type, lines) {
  const ledgers = await AccountLedger.find({ organizationId: orgOf(req), _id: { $in: lines.map((l) => l.ledgerId) } }).lean();
  const byId = new Map(ledgers.map((l) => [String(l._id), l]));
  const clean = lines.map((line, index) => {
    const ledger = byId.get(String(line.ledgerId));
    if (!ledger) throw httpError(404, 'NOT_FOUND', `Line ${index + 1}: ledger not found.`);
    if (ledger.active === false) throw httpError(409, 'LEDGER_ARCHIVED', `${ledger.name} is archived.`);
    const debit = Math.round(line.debitPaise || 0);
    const credit = Math.round(line.creditPaise || 0);
    if ((debit > 0) === (credit > 0)) throw httpError(422, 'ONE_SIDE', `Line ${index + 1}: enter a debit or a credit (one of them).`, [{ field: `lines.${index}`, message: 'one side' }]);
    return { ledgerId: ledger._id, debitPaise: debit, creditPaise: credit, note: line.note || '', ledger };
  });
  const dr = clean.reduce((sum, l) => sum + l.debitPaise, 0);
  const cr = clean.reduce((sum, l) => sum + l.creditPaise, 0);
  if (dr !== cr) throw httpError(422, 'NOT_BALANCED', `The debits (${(dr / 100).toFixed(2)}) and credits (${(cr / 100).toFixed(2)}) must be equal.`, [{ field: 'lines', message: String(dr - cr) }]);
  if (type === 'contra' && clean.some((l) => !isCashOrBank(l.ledger))) throw httpError(422, 'CONTRA_CASH_BANK', 'A contra is only between cash and bank ledgers.');
  if (type === 'payment' && !clean.some((l) => l.creditPaise && isCashOrBank(l.ledger))) throw httpError(422, 'PAYMENT_CASH_BANK', 'A payment goes out of a cash or bank ledger (credit it).');
  if (type === 'receipt' && !clean.some((l) => l.debitPaise && isCashOrBank(l.ledger))) throw httpError(422, 'RECEIPT_CASH_BANK', 'A receipt comes into a cash or bank ledger (debit it).');
  return { lines: clean.map(({ ledger, ...line }) => line), total: dr };
}

async function makeVoucher(req, { type, date, lines, total, narration = '', reference = '' }) {
  const day = date || indiaDate(0);
  if (day > indiaDate(0)) throw httpError(422, 'DATE_IN_FUTURE', 'The date cannot be after today.', [{ field: 'date', message: 'after today' }]);
  const when = dayToDate(day);
  const year = financialYear(when);
  const seq = await nextSequence(orgOf(req), `books.${type}.${year}`);
  const voucher = await Voucher.create({
    organizationId: orgOf(req), type, number: `${PREFIX[type]}/${year.slice(2)}/${String(seq).padStart(4, '0')}`, financialYear: year, date: when,
    lines, totalPaise: total, narration, reference, source: { kind: 'manual' }, status: 'posted', createdById: req.user?._id, createdByName: req.user?.name || '',
  });
  await audit(req, { action: 'voucher.created', entityType: 'Voucher', entityId: voucher._id, changes: { type, number: voucher.number, totalPaise: total } });
  return voucher;
}

// POST /erp/books/vouchers — a journal, contra, payment or receipt entered by hand.
async function createVoucher(req, body) {
  await ensureLedgers(orgOf(req));
  const { lines, total } = await checkedLines(req, body.type, body.lines);
  const voucher = await makeVoucher(req, { type: body.type, date: body.date, lines, total, narration: body.narration, reference: body.reference });
  return serializeVoucher(voucher.toObject());
}

const basisPoints = (pct) => Math.round((Number(pct) || 0) * 100);
const roundDiv = (n, d) => Math.floor((2 * n + d) / (2 * d));

// POST /erp/books/expenses — an expense: its ledger, the amount before GST and the GST on it (input
// tax), paid out of cash or bank (a payment) or owed to a party (a journal).
async function createExpense(req, body) {
  const organizationId = orgOf(req);
  await ensureLedgers(organizationId);
  const system = await systemLedgers(organizationId);
  const [expense, from] = await Promise.all([ledgerOf(req, body.ledgerId), ledgerOf(req, body.paidFromId)]);
  if (!['indirect_expenses', 'direct_expenses', 'purchase_accounts', 'fixed_assets'].includes(expense.group) && natureOf(expense.group) !== 'expense') {
    throw httpError(422, 'NOT_AN_EXPENSE', `${expense.name} is not an expense ledger.`, [{ field: 'ledgerId', message: 'not an expense' }]);
  }
  const amount = Math.round(body.amountPaise);
  const bp = basisPoints(body.gstRatePct);
  const igst = body.interState ? roundDiv(amount * bp, 10000) : 0;
  const half = body.interState ? 0 : roundDiv(amount * bp, 20000);
  const total = amount + igst + 2 * half;
  const lines = [
    { ledgerId: expense._id, debitPaise: amount, creditPaise: 0, note: '' },
    ...(half ? [{ ledgerId: system.input_cgst._id, debitPaise: half, creditPaise: 0 }, { ledgerId: system.input_sgst._id, debitPaise: half, creditPaise: 0 }] : []),
    ...(igst ? [{ ledgerId: system.input_igst._id, debitPaise: igst, creditPaise: 0 }] : []),
    { ledgerId: from._id, debitPaise: 0, creditPaise: total, note: '' },
  ];
  const type = isCashOrBank(from) ? 'payment' : 'journal';
  const voucher = await makeVoucher(req, { type, date: body.date, lines, total, narration: body.narration || expense.name, reference: body.reference || '' });
  return serializeVoucher(voucher.toObject());
}

// POST /erp/books/vouchers/:id/cancel — a voucher entered by hand (a document's goes with the document).
async function cancelVoucher(req, id, { reason = '' } = {}) {
  const voucher = await voucherOf(req, id);
  if ((voucher.source?.kind || 'manual') !== 'manual') throw httpError(409, 'FROM_DOCUMENT', `${voucher.number} comes from a document: cancel the document instead.`);
  if (voucher.status === 'cancelled') throw httpError(409, 'ALREADY_CANCELLED', `${voucher.number} is cancelled already.`);
  voucher.status = 'cancelled';
  voucher.cancelledAt = new Date();
  voucher.cancelReason = reason;
  await voucher.save();
  await BankStatementLine.updateMany({ organizationId: orgOf(req), voucherId: voucher._id }, { $set: { status: 'open' }, $unset: { voucherId: 1, voucherLineId: 1, matchedAt: 1 } });
  await audit(req, { action: 'voucher.cancelled', entityType: 'Voucher', entityId: voucher._id, changes: { number: voucher.number, reason } });
  return serializeVoucher(voucher.toObject());
}

// GET /erp/books/vouchers — the day book: vouchers of a period, newest first.
async function listVouchers(req, { from, to, type, ledgerId, q = '', status = 'posted', page = 1, limit = 50 } = {}) {
  await syncBooks(orgOf(req));
  const filter = { organizationId: orgOf(req) };
  if (from || to) filter.date = { ...(from && { $gte: indiaStart(from) }), ...(to && { $lt: new Date(indiaStart(to).getTime() + DAY_MS) }) };
  if (type) filter.type = type;
  if (status !== 'all') filter.status = status;
  if (ledgerId) filter['lines.ledgerId'] = oid(ledgerId);
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ number: pattern }, { narration: pattern }, { reference: pattern }];
  }
  const [items, total, sums] = await Promise.all([
    Voucher.find(filter).sort({ date: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Voucher.countDocuments(filter),
    Voucher.aggregate([{ $match: { ...filter, organizationId: oid(orgOf(req)) } }, { $group: { _id: null, totalPaise: { $sum: '$totalPaise' } } }]),
  ]);
  const ids = new Set();
  for (const v of items) for (const l of v.lines) ids.add(String(l.ledgerId));
  const names = new Map((await AccountLedger.find({ _id: { $in: [...ids] } }).select('name group').lean()).map((l) => [String(l._id), l]));
  return {
    items: await Promise.all(items.map((v) => serializeVoucher(v, names))),
    pagination: { page, limit, total, hasNextPage: page * limit < total },
    totalPaise: sums[0]?.totalPaise || 0,
  };
}

// GET /erp/books/vouchers/:id
async function getVoucher(req, id) {
  await syncBooks(orgOf(req));
  return serializeVoucher((await voucherOf(req, id)).toObject());
}

module.exports = {
  GROUP_KEYS, oid, orgOf, indiaStart, dayToDate, DAY_MS, bookOrder, ensureLedgers, systemLedgers, syncBooks, movements,
  serializeLedger, ledgerOf, listLedgers, createLedger, updateLedger, statement,
  serializeVoucher, createVoucher, createExpense, cancelVoucher, listVouchers, getVoucher, isCashOrBank, makeVoucher, TYPE_TEXT,
};
