const mongoose = require('mongoose');
const Order = require('../models/Order');
const Product = require('../models/Product');
const TaxInvoice = require('../models/TaxInvoice');
const { payablesOf } = require('./purchaseService');
const { indiaDate } = require('../utils/dates');

// agreem360 ERP (Phase 1 of docs/SUITE_10_PHASES_PLAN.md; D156, docs/ERP.md). Its home screen: the
// whole company's numbers, from what the CRM already keeps — sales billed (GST tax invoices less
// credit notes) and booked (orders), money still to come in, and stock. ERP is a back-office
// product: whoever has its module sees the company's figures, not only their own orders.
// Stock comes from the stock ledger (D157, services/inventoryService.js): its value at the weighted
// average cost, and also at the selling price; low = at or below the reorder level.
// Money to pay comes from purchase (D158, services/purchaseService.js): the suppliers' bills not yet
// settled, by how late they are.

const DAY_MS = 24 * 60 * 60 * 1000;
const AGE_BUCKETS = [['0-30', 30], ['31-60', 60], ['60+', Infinity]];
const LOW_LIST = 6;

const startOfIndiaDay = (now) => new Date(`${indiaDate(0, now)}T00:00:00+05:30`);
const startOfIndiaMonth = (now) => new Date(`${indiaDate(0, now).slice(0, 7)}-01T00:00:00+05:30`);

async function sales(organizationId, dayStart, monthStart) {
  const [billed, booked] = await Promise.all([
    TaxInvoice.aggregate([
      { $match: { organizationId, invoiceDate: { $gte: monthStart } } },
      { $group: { _id: { kind: '$kind', today: { $gte: ['$invoiceDate', dayStart] } }, totalPaise: { $sum: { $ifNull: ['$totals.grandTotalPaise', 0] } }, count: { $sum: 1 } } },
    ]),
    Order.aggregate([
      { $match: { organizationId, orderDate: { $gte: monthStart }, stage: { $ne: 'Cancelled' } } },
      { $group: { _id: { today: { $gte: ['$orderDate', dayStart] } }, totalPaise: { $sum: { $ifNull: ['$totals.grandTotalPaise', 0] } }, count: { $sum: 1 } } },
    ]),
  ]);
  const sum = (rows, test) => rows.filter((row) => test(row._id)).reduce((acc, row) => ({ totalPaise: acc.totalPaise + row.totalPaise, count: acc.count + row.count }), { totalPaise: 0, count: 0 });
  const net = (today) => {
    const invoices = sum(billed, (id) => id.kind === 'invoice' && (!today || id.today));
    const credits = sum(billed, (id) => id.kind === 'credit_note' && (!today || id.today));
    return { invoices: invoices.count, creditNotes: credits.count, netPaise: invoices.totalPaise - credits.totalPaise };
  };
  return {
    billed: { today: net(true), month: net(false) },
    booked: { today: sum(booked, (id) => id.today), month: sum(booked, () => true) },
  };
}

// Orders with money still to come (as GET /orders/dues: not cancelled, not marked collected), for
// the whole company, by how old the order is.
async function receivables(organizationId, now) {
  const rows = await Order.aggregate([
    { $match: { organizationId, stage: { $nin: ['Cancelled', 'Payment Collected'] } } },
    { $project: {
      orderDate: { $ifNull: ['$orderDate', '$createdAt'] },
      due: { $subtract: [{ $ifNull: ['$billedPaise', { $ifNull: ['$totals.grandTotalPaise', 0] }] }, { $ifNull: ['$amountPaidPaise', 0] }] },
    } },
    { $match: { due: { $gt: 0 } } },
  ]);
  const buckets = Object.fromEntries(AGE_BUCKETS.map(([name]) => [name, { count: 0, duePaise: 0 }]));
  let duePaise = 0;
  for (const row of rows) {
    const days = Math.max(0, Math.floor((now - new Date(row.orderDate)) / DAY_MS));
    const [name] = AGE_BUCKETS.find(([, upTo]) => days <= upTo);
    buckets[name].count += 1;
    buckets[name].duePaise += row.due;
    duePaise += row.due;
  }
  return { count: rows.length, duePaise, buckets };
}

async function stock(organizationId) {
  const live = { organizationId, deletedAt: null, active: { $ne: false } };
  const tracked = { ...live, stockQty: { $type: 'number' } };
  const [totals, low] = await Promise.all([
    Product.aggregate([
      { $match: live },
      { $group: {
        _id: null,
        products: { $sum: 1 },
        tracked: { $sum: { $cond: [{ $isNumber: '$stockQty' }, 1, 0] } },
        out: { $sum: { $cond: [{ $and: [{ $isNumber: '$stockQty' }, { $lte: ['$stockQty', 0] }] }, 1, 0] } },
        units: { $sum: { $cond: [{ $isNumber: '$stockQty' }, '$stockQty', 0] } },
        valuePaise: { $sum: { $cond: [{ $isNumber: '$stockQty' }, { $multiply: ['$stockQty', { $ifNull: ['$pricePaise', 0] }] }, 0] } },
        costPaise: { $sum: { $ifNull: ['$stockValuePaise', 0] } },
        low: { $sum: { $cond: [{ $and: [{ $isNumber: '$stockQty' }, { $gt: ['$reorderLevel', 0] }, { $lte: ['$stockQty', '$reorderLevel'] }] }, 1, 0] } },
      } },
    ]),
    Product.find(tracked).sort({ stockQty: 1, name: 1 }).limit(LOW_LIST).select('name unit stockQty').lean(),
  ]);
  const t = totals[0] || {};
  return {
    products: t.products || 0,
    tracked: t.tracked || 0,
    out: t.out || 0,
    units: t.units || 0,
    valueAtPricePaise: Math.round(t.valuePaise || 0),
    valuePaise: Math.round(t.costPaise || 0), // at the weighted average cost
    low: t.low || 0,
    lowest: low.map((p) => ({ id: p._id, name: p.name, unit: p.unit || '', quantity: p.stockQty })),
  };
}

async function recentInvoices(organizationId) {
  const items = await TaxInvoice.find({ organizationId }).sort({ invoiceDate: -1, createdAt: -1 }).limit(5)
    .select('kind number invoiceDate billTo.name billTo.company totals.grandTotalPaise orderId').lean();
  return items.map((i) => ({
    id: i._id, kind: i.kind, number: i.number, date: i.invoiceDate, orderId: i.orderId,
    party: i.billTo?.company || i.billTo?.name || '', totalPaise: i.totals?.grandTotalPaise || 0,
  }));
}

// GET /erp/summary
async function summary(req, now = new Date()) {
  const organizationId = new mongoose.Types.ObjectId(String(req.tenant.organizationId));
  const [salesNow, money, goods, invoices, owed] = await Promise.all([
    sales(organizationId, startOfIndiaDay(now), startOfIndiaMonth(now)),
    receivables(organizationId, now),
    stock(organizationId),
    recentInvoices(organizationId),
    payablesOf(organizationId, now),
  ]);
  const payables = { count: owed.count, duePaise: owed.duePaise, overduePaise: owed.overduePaise, creditPaise: owed.creditPaise, buckets: owed.buckets, dueSoon: owed.dueSoon.slice(0, 5) };
  return { at: now.toISOString(), sales: salesNow, receivables: money, payables, stock: goods, recentInvoices: invoices };
}

module.exports = { summary };
