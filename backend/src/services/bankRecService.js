const mongoose = require('mongoose');
const AccountLedger = require('../models/AccountLedger');
const Voucher = require('../models/Voucher');
const BankStatementLine = require('../models/BankStatementLine');
const books = require('./booksService');
const { indiaDate } = require('../utils/dates');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

// agreem360 ERP → Accounts → Bank reconciliation (D160; docs/ERP.md section 7). The bank's statement
// (a CSV the page reads) comes in line by line; each line is matched with the voucher line it is —
// the same amount on the same side of the bank ledger (money in: a debit, money out: a credit), up to
// a week apart, the nearest first. What the books do not have yet (bank charges, interest) becomes a
// voucher from the line; what the bank does not show yet (a cheque not cleared) stays open in the
// books. The reconciliation: the balance as per the books, and as per the bank.

const { oid, orgOf, indiaStart, dayToDate, DAY_MS, bookOrder } = books;
const dayNumber = (date) => Math.round(indiaStart(indiaDate(0, new Date(date))).getTime() / DAY_MS);
const WINDOW_DAYS = 7;

async function bankLedger(req, id) {
  const ledger = await books.ledgerOf(req, id);
  if (!['bank_accounts', 'bank_od'].includes(ledger.group)) throw httpError(409, 'NOT_A_BANK', `${ledger.name} is not a bank ledger.`);
  return ledger;
}

// The bank ledger's voucher lines (money in: debit, out: credit) not matched yet, with their voucher.
async function openBookLines(organizationId, ledgerId, { from, to } = {}) {
  const match = { organizationId: oid(organizationId), status: 'posted', 'lines.ledgerId': oid(ledgerId), ...((from || to) && { date: { ...(from && { $gte: from }), ...(to && { $lt: to }) } }) };
  const vouchers = (await Voucher.find(match).lean()).sort(bookOrder);
  const matched = new Set((await BankStatementLine.find({ organizationId, ledgerId, voucherLineId: { $type: 'objectId' } }).select('voucherLineId').lean()).map((l) => String(l.voucherLineId)));
  const out = [];
  for (const v of vouchers) {
    for (const line of v.lines) {
      if (String(line.ledgerId) !== String(ledgerId) || matched.has(String(line._id))) continue;
      out.push({ voucherId: v._id, voucherLineId: line._id, date: v.date, number: v.number, type: v.type, narration: v.narration || '', reference: v.reference || '', amountPaise: line.debitPaise - line.creditPaise });
    }
  }
  return out;
}

// Open statement lines matched with open voucher lines: same amount and side, within a week, nearest first.
async function autoMatch(organizationId, ledgerId) {
  const lines = await BankStatementLine.find({ organizationId, ledgerId, status: 'open' }).sort({ date: 1, _id: 1 });
  if (!lines.length) return 0;
  const book = await openBookLines(organizationId, ledgerId);
  const used = new Set();
  let matched = 0;
  for (const line of lines) {
    let best = null;
    for (const entry of book) {
      if (used.has(String(entry.voucherLineId)) || entry.amountPaise !== line.amountPaise) continue;
      const gap = Math.abs(dayNumber(entry.date) - dayNumber(line.date));
      if (gap > WINDOW_DAYS) continue;
      // The nearest day; on the same day, a reference both carry; else the entry made first.
      const text = `${line.description} ${line.reference}`.toLowerCase();
      const sameRef = Boolean(entry.reference) && text.includes(entry.reference.toLowerCase());
      const score = gap * 10 - (sameRef ? 5 : 0);
      if (!best || score < best.score) best = { entry, score };
    }
    if (!best) continue;
    used.add(String(best.entry.voucherLineId));
    line.status = 'matched';
    line.voucherId = best.entry.voucherId;
    line.voucherLineId = best.entry.voucherLineId;
    line.matchedAt = new Date();
    try {
      await line.save();
      matched += 1;
    } catch (error) {
      if (error?.code !== 11000) throw error; // matched at the same moment elsewhere
    }
  }
  return matched;
}

// POST /erp/books/bank/:ledgerId/statement { rows } — the statement's lines (the page reads the CSV):
// a line seen before is skipped; then they are matched.
async function importStatement(req, ledgerId, { rows }) {
  const ledger = await bankLedger(req, ledgerId);
  await books.syncBooks(orgOf(req));
  const seen = new Map();
  let added = 0;
  for (const row of rows) {
    const description = String(row.description || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const base = `${row.date}|${row.amountPaise}|${description.toLowerCase()}|${String(row.reference || '').trim()}`;
    const n = (seen.get(base) || 0) + 1; // the same line twice in one statement (two equal charges) counts twice
    seen.set(base, n);
    try {
      await BankStatementLine.create({
        organizationId: orgOf(req), ledgerId: ledger._id, date: dayToDate(row.date), description, reference: String(row.reference || '').trim().slice(0, 80),
        amountPaise: row.amountPaise, ...(Number.isFinite(row.balancePaise) && { balancePaise: row.balancePaise }), key: `${base}|${n}`,
      });
      added += 1;
    } catch (error) {
      if (error?.code !== 11000) throw error; // imported before
    }
  }
  const matched = await autoMatch(orgOf(req), ledger._id);
  await audit(req, { action: 'bank.statement_imported', entityType: 'AccountLedger', entityId: ledger._id, changes: { rows: rows.length, added, matched } });
  return { added, skipped: rows.length - added, matched };
}

const serializeLine = (l) => ({
  id: l._id, date: l.date, description: l.description || '', reference: l.reference || '', amountPaise: l.amountPaise, balancePaise: l.balancePaise ?? null,
  status: l.status, voucherId: l.voucherId || null, voucherLineId: l.voucherLineId || null,
});

// GET /erp/books/bank/:ledgerId?from&to — the statement's lines (matched with their voucher, or not),
// the book's lines the bank has not shown, and the reconciliation.
async function reconcile(req, ledgerId, { from, to = indiaDate(0) } = {}) {
  const ledger = await bankLedger(req, ledgerId);
  await books.syncBooks(orgOf(req));
  const organizationId = orgOf(req);
  const end = new Date(indiaStart(to).getTime() + DAY_MS);
  const start = from ? indiaStart(from) : null;
  const [lines, bookOpen, moved] = await Promise.all([
    BankStatementLine.find({ organizationId, ledgerId: ledger._id, date: { $lt: end, ...(start && { $gte: start }) } }).sort({ date: 1, _id: 1 }).lean(),
    openBookLines(organizationId, ledger._id, { to: end }),
    books.movements(organizationId, { before: end }),
  ]);
  const vouchers = new Map((await Voucher.find({ _id: { $in: lines.map((l) => l.voucherId).filter(Boolean) } }).select('number type date narration').lean()).map((v) => [String(v._id), v]));
  const bookBalance = (ledger.openingPaise || 0) + (moved.get(String(ledger._id))?.before || 0);
  // Money in the books not yet in the bank (deposits not cleared), and out of it (cheques not presented).
  const notCleared = bookOpen.filter((l) => l.amountPaise > 0).reduce((s, l) => s + l.amountPaise, 0);
  const notPresented = bookOpen.filter((l) => l.amountPaise < 0).reduce((s, l) => s - l.amountPaise, 0);
  const lastWithBalance = [...lines].reverse().find((l) => Number.isFinite(l.balancePaise));
  return {
    ledger: books.serializeLedger(ledger.toObject()),
    statement: lines.map((l) => ({ ...serializeLine(l), voucher: l.voucherId && vouchers.get(String(l.voucherId)) ? { id: l.voucherId, number: vouchers.get(String(l.voucherId)).number, type: vouchers.get(String(l.voucherId)).type } : null })),
    bookOpen,
    summary: {
      bookBalancePaise: bookBalance, notClearedPaise: notCleared, notPresentedPaise: notPresented,
      bankBalancePaise: bookBalance - notCleared + notPresented, // as the bank should show it
      statementBalancePaise: lastWithBalance ? lastWithBalance.balancePaise : null,
      openLines: lines.filter((l) => l.status === 'open').length,
    },
  };
}

async function lineOf(req, id) {
  const line = mongoose.isValidObjectId(id) ? await BankStatementLine.findOne({ _id: id, organizationId: orgOf(req) }) : null;
  if (!line) throw httpError(404, 'NOT_FOUND', 'Statement line not found');
  return line;
}

// POST /erp/books/bank/lines/:id/match { voucherLineId } — matched by hand (the amounts must agree).
async function match(req, id, { voucherLineId }) {
  const line = await lineOf(req, id);
  const voucher = await Voucher.findOne({ organizationId: orgOf(req), status: 'posted', 'lines._id': voucherLineId }).lean();
  const entry = voucher?.lines.find((l) => String(l._id) === String(voucherLineId));
  if (!entry || String(entry.ledgerId) !== String(line.ledgerId)) throw httpError(404, 'NOT_FOUND', 'That entry is not on this bank ledger.');
  if (entry.debitPaise - entry.creditPaise !== line.amountPaise) throw httpError(422, 'AMOUNTS_DIFFER', 'The amounts are not the same.');
  if (await BankStatementLine.exists({ organizationId: orgOf(req), voucherLineId, _id: { $ne: line._id } })) throw httpError(409, 'ALREADY_MATCHED', 'That entry is matched with another statement line.');
  Object.assign(line, { status: 'matched', voucherId: voucher._id, voucherLineId, matchedAt: new Date() });
  await line.save();
  return serializeLine(line);
}

// POST /erp/books/bank/lines/:id/unmatch, /ignore, /open
async function setState(req, id, state) {
  const line = await lineOf(req, id);
  line.status = state;
  line.voucherId = undefined;
  line.voucherLineId = undefined;
  line.matchedAt = undefined;
  await line.save();
  return serializeLine(line);
}

// POST /erp/books/bank/lines/:id/voucher { ledgerId, narration } — what only the bank knew (charges,
// interest): a payment (money out) or receipt (money in) on the statement's day, matched at once.
async function voucherFor(req, id, { ledgerId, narration = '' }) {
  const line = await lineOf(req, id);
  if (line.status === 'matched') throw httpError(409, 'ALREADY_MATCHED', 'This line is matched already.');
  const other = await books.ledgerOf(req, ledgerId);
  const amount = Math.abs(line.amountPaise);
  const into = line.amountPaise > 0;
  const lines = into
    ? [{ ledgerId: line.ledgerId, debitPaise: amount, creditPaise: 0 }, { ledgerId: other._id, debitPaise: 0, creditPaise: amount }]
    : [{ ledgerId: other._id, debitPaise: amount, creditPaise: 0 }, { ledgerId: line.ledgerId, debitPaise: 0, creditPaise: amount }];
  const voucher = await books.makeVoucher(req, {
    type: into ? 'receipt' : 'payment', date: indiaDate(0, line.date), lines, total: amount, narration: narration || line.description, reference: line.reference,
  });
  const bankLine = voucher.lines.find((l) => String(l.ledgerId) === String(line.ledgerId));
  Object.assign(line, { status: 'matched', voucherId: voucher._id, voucherLineId: bankLine._id, matchedAt: new Date() });
  await line.save();
  return { line: serializeLine(line), voucher: await books.serializeVoucher(voucher.toObject()) };
}

// The bank ledgers, for the page's choice.
async function bankLedgers(req) {
  await books.syncBooks(orgOf(req));
  const ledgers = await AccountLedger.find({ organizationId: orgOf(req), group: { $in: ['bank_accounts', 'bank_od'] }, active: true }).sort({ name: 1 }).lean();
  return ledgers.map((l) => books.serializeLedger(l));
}

module.exports = { importStatement, reconcile, match, setState, voucherFor, bankLedgers, autoMatch };
