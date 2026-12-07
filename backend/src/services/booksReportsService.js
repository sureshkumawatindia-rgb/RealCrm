const AccountLedger = require('../models/AccountLedger');
const Voucher = require('../models/Voucher');
const StockMove = require('../models/StockMove');
const DeliveryChallan = require('../models/DeliveryChallan');
const books = require('./booksService');
const { GROUPS, natureOf, groupName, primaryOf } = require('../constants/accountGroups');
const { indiaDate } = require('../utils/dates');
const httpError = require('../utils/httpError');

// agreem360 ERP → Accounts (D160; docs/ERP.md section 7): the trial balance, profit & loss, the
// balance sheet and what is outstanding, from the vouchers.
//
// Stock is valued from the stock ledger (periodic, as Tally's integrated inventory): opening and
// closing stock come into the trading account, and the closing stock onto the balance sheet. Goods
// out on a delivery challan stay the company's stock until the customer keeps them (invoiced). Stock
// that came into the stock ledger without a purchase (the stock a company had when ERP began, catch-
// ups, costs given later) is "stock brought in": it adds to the opening stock of the period it came
// in, and stands beside the capital on the balance sheet — so profit counts only what was bought
// and sold.

const { oid, orgOf, indiaStart, DAY_MS } = books;
const BROUGHT_IN = ['opening', 'reconcile', 'revalue'];
const endOf = (day) => new Date(indiaStart(day).getTime() + DAY_MS);
const sumOf = (rows) => Math.round(rows[0]?.v || 0);

function checkDay(day, field) {
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw httpError(400, 'VALIDATION_ERROR', 'Choose a date.', [{ field, message: 'not a date' }]);
}

// Today's financial year's first day (1 April), for a period not given.
function yearStart(day = indiaDate(0)) {
  const [y, m] = day.split('-').map(Number);
  return `${m >= 4 ? y : y - 1}-04-01`;
}

// --- stock in the books ---------------------------------------------------------------------------------
async function stockValueBefore(organizationId, at) {
  return sumOf(await StockMove.aggregate([{ $match: { organizationId: oid(organizationId), at: { $lt: at } } }, { $group: { _id: null, v: { $sum: '$valuePaise' } } }]));
}

async function broughtIn(organizationId, from, to) {
  const at = { $lt: to, ...(from && { $gte: from }) };
  return sumOf(await StockMove.aggregate([{ $match: { organizationId: oid(organizationId), kind: { $in: BROUGHT_IN }, at } }, { $group: { _id: null, v: { $sum: '$valuePaise' } } }]));
}

// Goods out on delivery challans at a moment, still the company's (what was invoiced since left).
async function goodsOutBefore(organizationId, at) {
  const [moved, invoiced] = await Promise.all([
    StockMove.aggregate([{ $match: { organizationId: oid(organizationId), kind: { $in: ['challan_out', 'challan_in'] }, at: { $lt: at } } }, { $group: { _id: null, v: { $sum: '$valuePaise' } } }]),
    DeliveryChallan.aggregate([{ $match: { organizationId: oid(organizationId), invoicedAt: { $lt: at } } }, { $group: { _id: null, v: { $sum: '$invoicedCostPaise' } } }]),
  ]);
  return Math.max(-sumOf(moved) - sumOf(invoiced), 0);
}

async function stockAt(organizationId, at) {
  const [inStock, out] = await Promise.all([stockValueBefore(organizationId, at), goodsOutBefore(organizationId, at)]);
  return { inStockPaise: inStock, onChallansPaise: out, totalPaise: inStock + out };
}

// --- balances --------------------------------------------------------------------------------------------
async function ledgersWithBalances(organizationId, { before, from } = {}) {
  const [ledgers, moved] = await Promise.all([AccountLedger.find({ organizationId }).lean(), books.movements(organizationId, { before, from })]);
  return ledgers.map((l) => {
    const m = moved.get(String(l._id)) || { before: 0, dr: 0, cr: 0 };
    const opening = (l.openingPaise || 0) + m.before; // at the period's start (from), or the balance (no from)
    return { ledger: l, opening, dr: m.dr, cr: m.cr, closing: opening + m.dr - m.cr };
  });
}

const row = (l, amountPaise) => ({ id: l._id, name: l.name, group: l.group, groupName: groupName(l.group), amountPaise });

// GET /erp/books/trial-balance?asOf — every ledger's balance (debit or credit), by group.
async function trialBalance(req, { asOf = indiaDate(0) } = {}) {
  checkDay(asOf, 'asOf');
  await books.syncBooks(orgOf(req));
  const list = await ledgersWithBalances(orgOf(req), { before: endOf(asOf) });
  const groups = new Map();
  let debit = 0;
  let credit = 0;
  let openings = 0;
  for (const { ledger, closing } of list) {
    openings += ledger.openingPaise || 0;
    if (!closing) continue;
    const top = primaryOf(ledger.group);
    const entry = groups.get(top.key) || { key: top.key, name: top.name, nature: top.nature, debitPaise: 0, creditPaise: 0, ledgers: [] };
    if (closing > 0) entry.debitPaise += closing;
    else entry.creditPaise += -closing;
    entry.ledgers.push({ id: ledger._id, name: ledger.name, group: ledger.group, groupName: groupName(ledger.group), debitPaise: closing > 0 ? closing : 0, creditPaise: closing < 0 ? -closing : 0 });
    groups.set(top.key, entry);
    if (closing > 0) debit += closing;
    else credit += -closing;
  }
  const order = GROUPS.filter((g) => !g.parent).map((g) => g.key);
  return {
    asOf,
    groups: [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map((g) => ({ ...g, ledgers: g.ledgers.sort((a, b) => a.name.localeCompare(b.name)) })),
    // Openings that do not balance (as Tally shows): the side that makes the totals equal.
    openingDifferencePaise: openings,
    debitPaise: debit + (openings < 0 ? -openings : 0),
    creditPaise: credit + (openings > 0 ? openings : 0),
  };
}

// The profit of a period from ledger movements and stock (the trading account, then the rest).
async function profitOf(organizationId, start, end) {
  const list = await ledgersWithBalances(organizationId, { before: end, from: start });
  const sections = { sales: [], directIncomes: [], indirectIncomes: [], purchases: [], directExpenses: [], indirectExpenses: [] };
  for (const { ledger, dr, cr, closing } of list) {
    const nature = natureOf(ledger.group);
    if (nature !== 'income' && nature !== 'expense') continue;
    // In the period; with no start, everything up to the end (the profit so far, for the balance sheet).
    const net = start ? dr - cr : closing;
    const amount = nature === 'income' ? -net : net;
    if (!amount) continue;
    const top = primaryOf(ledger.group).key;
    const key = top === 'sales_accounts' ? 'sales' : top === 'purchase_accounts' ? 'purchases' : top === 'direct_incomes' ? 'directIncomes'
      : top === 'direct_expenses' ? 'directExpenses' : top === 'indirect_incomes' ? 'indirectIncomes' : 'indirectExpenses';
    sections[key].push(row(ledger, amount));
  }
  const total = (key) => sections[key].reduce((sum, r) => sum + r.amountPaise, 0);
  const [opening, closing, brought] = await Promise.all([start ? stockAt(organizationId, start) : { totalPaise: 0, inStockPaise: 0, onChallansPaise: 0 }, stockAt(organizationId, end), broughtIn(organizationId, start, end)]);
  const grossProfit = total('sales') + total('directIncomes') + closing.totalPaise - (opening.totalPaise + brought + total('purchases') + total('directExpenses'));
  const netProfit = grossProfit + total('indirectIncomes') - total('indirectExpenses');
  for (const key of Object.keys(sections)) sections[key].sort((a, b) => b.amountPaise - a.amountPaise);
  return {
    sections, totals: Object.fromEntries(Object.keys(sections).map((key) => [key, total(key)])),
    openingStockPaise: opening.totalPaise, broughtInPaise: brought, closingStockPaise: closing.totalPaise, closingStock: closing, grossProfitPaise: grossProfit, netProfitPaise: netProfit,
  };
}

// GET /erp/books/profit-loss?from&to — the trading account (gross profit) and the profit & loss (net).
async function profitAndLoss(req, { from, to = indiaDate(0) } = {}) {
  const first = from || yearStart(to);
  checkDay(first, 'from');
  checkDay(to, 'to');
  if (first > to) throw httpError(400, 'VALIDATION_ERROR', 'The first day must not be after the last.', [{ field: 'from', message: 'after to' }]);
  await books.syncBooks(orgOf(req));
  return { from: first, to, ...(await profitOf(orgOf(req), indiaStart(first), endOf(to))) };
}

const SHEET = [
  ['liabilities', ['capital', 'loans', 'current_liabilities', 'suspense']],
  ['assets', ['fixed_assets', 'investments', 'current_assets']],
];

// GET /erp/books/balance-sheet?asOf — what the company owns and owes; the profit so far on the
// liabilities side. It always balances (openings that do not balance show as such).
async function balanceSheet(req, { asOf = indiaDate(0) } = {}) {
  checkDay(asOf, 'asOf');
  await books.syncBooks(orgOf(req));
  const end = endOf(asOf);
  const list = await ledgersWithBalances(orgOf(req), { before: end });
  const groups = new Map();
  let openings = 0;
  for (const { ledger, closing } of list) {
    openings += ledger.openingPaise || 0;
    const nature = natureOf(ledger.group);
    if (nature !== 'asset' && nature !== 'liability') continue;
    if (!closing) continue;
    const amount = nature === 'asset' ? closing : -closing;
    const top = primaryOf(ledger.group);
    const entry = groups.get(top.key) || { key: top.key, name: top.name, nature, amountPaise: 0, items: [] };
    entry.amountPaise += amount;
    const sub = ledger.group === top.key ? null : ledger.group;
    entry.items.push({ ...row(ledger, amount), subGroup: sub, subGroupName: sub ? groupName(sub) : '' });
    groups.set(top.key, entry);
  }
  const [profit, stock, brought] = await Promise.all([profitOf(orgOf(req), null, end), stockAt(orgOf(req), end), broughtIn(orgOf(req), null, end)]);
  // Closing stock with the current assets; stock brought in beside the capital.
  const current = groups.get('current_assets') || { key: 'current_assets', name: 'Current Assets', nature: 'asset', amountPaise: 0, items: [] };
  if (stock.totalPaise) {
    current.items.unshift({ id: null, name: 'Closing stock', group: 'stock', groupName: 'Stock-in-Hand', amountPaise: stock.totalPaise, subGroup: 'stock_in_hand', subGroupName: 'Stock-in-Hand', stock: true });
    current.amountPaise += stock.totalPaise;
    groups.set('current_assets', current);
  }
  const capital = groups.get('capital') || { key: 'capital', name: 'Capital Account', nature: 'liability', amountPaise: 0, items: [] };
  if (brought) {
    capital.items.push({ id: null, name: 'Stock brought in', group: 'stock', groupName: 'Stock', amountPaise: brought, broughtIn: true });
    capital.amountPaise += brought;
    groups.set('capital', capital);
  }
  const sides = Object.fromEntries(SHEET.map(([name, keys]) => [name, keys.map((key) => groups.get(key)).filter(Boolean)]));
  const extra = [
    { key: 'profit', name: 'Profit & Loss A/c', amountPaise: profit.netProfitPaise },
    ...(openings ? [{ key: 'opening_difference', name: 'Difference in opening balances', amountPaise: openings }] : []),
  ];
  const sum = (list2) => list2.reduce((s, g) => s + g.amountPaise, 0);
  return {
    asOf,
    liabilities: [...sides.liabilities, ...extra],
    assets: sides.assets,
    liabilitiesPaise: sum(sides.liabilities) + sum(extra),
    assetsPaise: sum(sides.assets),
    closingStock: stock,
  };
}

// --- what is outstanding, by bill -----------------------------------------------------------------------------
const AGES = [['0-30', 30], ['31-60', 60], ['61-90', 90], ['90+', Infinity]];

// GET /erp/books/outstanding?kind=customer|supplier&asOf — each party's bills not settled yet: a
// payment or note settles the bill it names, the rest the oldest first; the age of each bill.
async function outstanding(req, { kind = 'customer', asOf = indiaDate(0) } = {}) {
  checkDay(asOf, 'asOf');
  await books.syncBooks(orgOf(req));
  const organizationId = orgOf(req);
  const group = kind === 'supplier' ? 'sundry_creditors' : 'sundry_debtors';
  const ledgers = await AccountLedger.find({ organizationId, group }).lean();
  const end = endOf(asOf);
  const vouchers = await Voucher.find({ organizationId, status: 'posted', date: { $lt: end }, 'lines.ledgerId': { $in: ledgers.map((l) => l._id) } }).sort({ date: 1, _id: 1 }).lean();
  const sign = kind === 'supplier' ? -1 : 1; // a supplier's bills are credits
  const parties = [];
  const buckets = Object.fromEntries(AGES.map(([name]) => [name, { count: 0, duePaise: 0 }]));
  let total = 0;
  let advances = 0;
  const today = indiaStart(asOf).getTime();
  for (const ledger of ledgers) {
    const bills = [];
    const settles = [];
    if ((ledger.openingPaise || 0) * sign > 0) bills.push({ id: 'opening', number: '', date: ledger.createdAt, amount: ledger.openingPaise * sign, left: ledger.openingPaise * sign, opening: true });
    else if ((ledger.openingPaise || 0) * sign < 0) settles.push({ amount: -ledger.openingPaise * sign, billId: null });
    for (const v of vouchers) {
      for (const l of v.lines.filter((x) => String(x.ledgerId) === String(ledger._id))) {
        const amount = (l.debitPaise - l.creditPaise) * sign;
        if (amount > 0) {
          const id = l.billId && (v.type === 'sales' || v.type === 'purchase') ? String(l.billId) : String(v._id);
          bills.push({ id, number: l.billNumber || v.number, date: v.date, amount, left: amount, type: v.type });
        } else if (amount < 0) settles.push({ amount: -amount, billId: l.billId ? String(l.billId) : null });
      }
    }
    // Named bills first, then the oldest.
    let loose = 0;
    for (const s of settles) {
      const bill = s.billId && bills.find((b) => b.id === s.billId && b.left > 0);
      if (bill) {
        const take = Math.min(bill.left, s.amount);
        bill.left -= take;
        loose += s.amount - take;
      } else loose += s.amount;
    }
    for (const bill of bills) {
      if (loose <= 0) break;
      const take = Math.min(bill.left, loose);
      bill.left -= take;
      loose -= take;
    }
    const open = bills.filter((b) => b.left > 0).map((b) => {
      const days = Math.max(Math.floor((today - indiaStart(indiaDate(0, new Date(b.date))).getTime()) / DAY_MS), 0);
      const [bucket] = AGES.find(([, upTo]) => days <= upTo);
      buckets[bucket].count += 1;
      buckets[bucket].duePaise += b.left;
      return { id: b.opening ? null : b.id, number: b.number, date: b.date, amountPaise: b.amount, duePaise: b.left, days, bucket, opening: Boolean(b.opening) };
    });
    const due = open.reduce((s, b) => s + b.duePaise, 0);
    total += due;
    advances += loose;
    if (due || loose) parties.push({ id: ledger._id, name: ledger.name, gstin: ledger.gstin || '', duePaise: due, advancePaise: loose, oldestDays: open.length ? Math.max(...open.map((b) => b.days)) : 0, bills: open.sort((a, b) => new Date(a.date) - new Date(b.date)) });
  }
  return { kind, asOf, duePaise: total, advancePaise: advances, buckets, parties: parties.sort((a, b) => b.duePaise - a.duePaise) };
}

module.exports = { trialBalance, profitAndLoss, balanceSheet, outstanding, stockAt, broughtIn, yearStart, endOf, profitOf };
