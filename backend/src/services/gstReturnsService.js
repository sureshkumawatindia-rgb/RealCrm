const TaxInvoice = require('../models/TaxInvoice');
const PurchaseBill = require('../models/PurchaseBill');
const Voucher = require('../models/Voucher');
const AccountLedger = require('../models/AccountLedger');
const books = require('./booksService');
const { stateName } = require('../constants/gst');
const httpError = require('../utils/httpError');
const { indiaDate } = require('../utils/dates');

// agreem360 ERP → Accounts → GST (D160; docs/ERP.md section 7): a month's GST summaries for the CA —
// GSTR-1 (the tax invoices and credit notes, in its tables: B2B, B2C large, B2C small, credit notes
// to registered and to unregistered buyers, exports, HSN summary, documents issued), GSTR-3B (output
// tax, reverse charge, input tax credit, what is left to pay) and the ITC register (purchase bills,
// debit notes and expenses with GST). Amounts in paise. From August 2024 an inter-state invoice to
// an unregistered buyer above ₹1 lakh is "B2C large".

const { oid, orgOf, indiaStart } = books;
const B2CL_ABOVE = 1_00_000_00; // ₹1,00,000 in paise

function monthRange(month = indiaDate(0).slice(0, 7)) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw httpError(400, 'VALIDATION_ERROR', 'Choose a month.', [{ field: 'month', message: 'YYYY-MM' }]);
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { month, start: indiaStart(`${month}-01`), end: indiaStart(`${next}-01`) };
}
const pos = (code) => (code ? `${code}-${stateName(code)}` : '');
const day = (date) => indiaDate(0, new Date(date));

// A document's lines by GST rate (its taxable value and tax at each rate).
const ratesOf = (doc) => (doc.totals?.byRate?.length ? doc.totals.byRate : [{ ratePct: 0, taxablePaise: doc.totals?.taxablePaise || 0, cgstPaise: doc.totals?.cgstPaise || 0, sgstPaise: doc.totals?.sgstPaise || 0, igstPaise: doc.totals?.igstPaise || 0 }]);

async function documentsOf(organizationId, start, end) {
  return TaxInvoice.find({ organizationId, invoiceDate: { $gte: start, $lt: end } }).sort({ invoiceDate: 1, number: 1 }).lean();
}

// GET /erp/books/gstr1?month — the month's outward supplies in GSTR-1's tables.
async function gstr1(req, { month } = {}) {
  const range = monthRange(month);
  const docs = await documentsOf(orgOf(req), range.start, range.end);
  const invoices = docs.filter((d) => d.kind === 'invoice');
  const notes = docs.filter((d) => d.kind === 'credit_note');
  const originals = new Map((await TaxInvoice.find({ organizationId: orgOf(req), _id: { $in: notes.map((n) => n.invoiceId).filter(Boolean) } }).select('number invoiceDate totals supply billTo').lean()).map((i) => [String(i._id), i]));
  const isB2cl = (doc) => !doc.billTo?.gstin && doc.supply?.interState && !doc.supply?.zeroRated && (doc.totals?.grandTotalPaise || 0) > B2CL_ABOVE;
  const tax = (r) => ({ taxablePaise: r.taxablePaise || 0, igstPaise: r.igstPaise || 0, cgstPaise: r.cgstPaise || 0, sgstPaise: r.sgstPaise || 0 });

  const b2b = [];
  const b2cl = [];
  const exp = [];
  const b2cs = new Map();
  const addB2cs = (doc, sign) => {
    for (const r of ratesOf(doc)) {
      const key = `${doc.supply?.placeOfSupplyCode || ''}|${r.ratePct}`;
      const entry = b2cs.get(key) || { placeOfSupply: pos(doc.supply?.placeOfSupplyCode), ratePct: r.ratePct, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
      for (const [k, v] of Object.entries(tax(r))) entry[k] += sign * v;
      b2cs.set(key, entry);
    }
  };
  for (const doc of invoices) {
    const base = { number: doc.number, date: day(doc.invoiceDate), valuePaise: doc.totals?.grandTotalPaise || 0, placeOfSupply: pos(doc.supply?.placeOfSupplyCode) };
    if (doc.supply?.zeroRated) {
      exp.push({ ...base, gstin: doc.billTo?.gstin || '', name: doc.billTo?.company || doc.billTo?.name || '', taxablePaise: doc.totals?.taxablePaise || 0 });
    } else if (doc.billTo?.gstin) {
      for (const r of ratesOf(doc)) b2b.push({ ...base, gstin: doc.billTo.gstin, name: doc.billTo.company || doc.billTo.name || '', reverseCharge: 'N', ratePct: r.ratePct, ...tax(r) });
    } else if (isB2cl(doc)) {
      for (const r of ratesOf(doc)) b2cl.push({ ...base, ratePct: r.ratePct, ...tax(r) });
    } else addB2cs(doc, 1);
  }
  const cdnr = [];
  const cdnur = [];
  for (const note of notes) {
    const original = originals.get(String(note.invoiceId));
    const base = {
      number: note.number, date: day(note.invoiceDate), originalNumber: note.invoiceNumber || '', originalDate: original ? day(original.invoiceDate) : '',
      valuePaise: note.totals?.grandTotalPaise || 0, placeOfSupply: pos(note.supply?.placeOfSupplyCode),
    };
    if (note.billTo?.gstin) {
      for (const r of ratesOf(note)) cdnr.push({ ...base, gstin: note.billTo.gstin, name: note.billTo.company || note.billTo.name || '', noteType: 'C', ratePct: r.ratePct, ...tax(r) });
    } else if (original && (isB2cl(original) || original.supply?.zeroRated)) {
      for (const r of ratesOf(note)) cdnur.push({ ...base, type: original.supply?.zeroRated ? 'EXPWOP' : 'B2CL', ratePct: r.ratePct, ...tax(r) });
    } else addB2cs(note, -1);
  }
  // HSN summary: invoices less credit notes, by HSN, unit and rate.
  const hsn = new Map();
  for (const doc of docs) {
    const sign = doc.kind === 'credit_note' ? -1 : 1;
    for (const item of doc.items || []) {
      const key = `${item.hsnSac || ''}|${item.unit || ''}|${item.gstRatePct || 0}`;
      const entry = hsn.get(key) || { hsnSac: item.hsnSac || '', unit: item.unit || '', ratePct: item.gstRatePct || 0, quantity: 0, valuePaise: 0, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
      entry.quantity = Math.round((entry.quantity + sign * (item.quantity || 0)) * 1000) / 1000;
      entry.valuePaise += sign * (item.totalPaise || 0);
      for (const [k, v] of Object.entries(tax(item))) entry[k] += sign * v;
      hsn.set(key, entry);
    }
  }
  const range2 = (list) => (list.length ? { from: list[0].number, to: list[list.length - 1].number, count: list.length } : null);
  return {
    month: range.month,
    b2b, b2cl, b2cs: [...b2cs.values()].filter((r) => r.taxablePaise || r.igstPaise || r.cgstPaise || r.sgstPaise), cdnr, cdnur, exp,
    hsn: [...hsn.values()].sort((a, b) => a.hsnSac.localeCompare(b.hsnSac) || a.ratePct - b.ratePct),
    docs: { invoices: range2(invoices), creditNotes: range2(notes) },
    totals: {
      invoices: invoices.length, creditNotes: notes.length,
      taxablePaise: invoices.reduce((s, d) => s + (d.totals?.taxablePaise || 0), 0) - notes.reduce((s, d) => s + (d.totals?.taxablePaise || 0), 0),
      taxPaise: invoices.reduce((s, d) => s + (d.totals?.taxPaise || 0), 0) - notes.reduce((s, d) => s + (d.totals?.taxPaise || 0), 0),
    },
  };
}

const HEADS = ['igstPaise', 'cgstPaise', 'sgstPaise'];
const zero = () => ({ taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 });
function add(target, doc, sign = 1) {
  const t = doc.totals || {};
  target.taxablePaise += sign * (t.taxablePaise || 0);
  target.igstPaise += sign * (t.igstPaise || 0);
  target.cgstPaise += sign * (t.cgstPaise || 0);
  target.sgstPaise += sign * (t.sgstPaise || 0);
}

// The input tax ledgers' movement in the month (purchase bills, debit notes, expenses — from the books).
async function inputTax(organizationId, start, end) {
  const ledgers = await AccountLedger.find({ organizationId, systemKey: { $in: ['input_igst', 'input_cgst', 'input_sgst'] } }).select('systemKey').lean();
  const head = new Map(ledgers.map((l) => [String(l._id), `${l.systemKey.replace('input_', '')}Paise`]));
  const rows = await Voucher.aggregate([
    { $match: { organizationId: oid(organizationId), status: 'posted', date: { $gte: start, $lt: end } } },
    { $unwind: '$lines' },
    { $match: { 'lines.ledgerId': { $in: ledgers.map((l) => l._id) } } },
    { $group: { _id: '$lines.ledgerId', dr: { $sum: '$lines.debitPaise' }, cr: { $sum: '$lines.creditPaise' } } },
  ]);
  const out = { igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
  for (const r of rows) out[head.get(String(r._id))] += r.dr - r.cr;
  return out;
}

// GET /erp/books/gstr3b?month — the month's summary: output tax, reverse charge, input tax credit,
// and what is left to pay in cash (each head on its own; the CA sets credit off across heads).
async function gstr3b(req, { month } = {}) {
  const range = monthRange(month);
  await books.syncBooks(orgOf(req));
  const organizationId = orgOf(req);
  const [docs, purchases, itc] = await Promise.all([
    documentsOf(organizationId, range.start, range.end),
    PurchaseBill.find({ organizationId, status: { $ne: 'cancelled' }, billDate: { $gte: range.start, $lt: range.end } }).lean(),
    inputTax(organizationId, range.start, range.end),
  ]);
  const outward = zero();
  const zeroRated = zero();
  for (const doc of docs) add(doc.supply?.zeroRated ? zeroRated : outward, doc, doc.kind === 'credit_note' ? -1 : 1);
  const reverse = zero();
  const reverseItc = { igstPaise: 0, cgstPaise: 0, sgstPaise: 0 };
  for (const bill of purchases.filter((b) => b.reverseCharge)) {
    const sign = bill.kind === 'debit_note' ? -1 : 1;
    add(reverse, bill, sign);
    if (bill.itcEligible !== false) for (const h of HEADS) reverseItc[h] += sign * (bill.totals?.[h] || 0);
  }
  const otherItc = Object.fromEntries(HEADS.map((h) => [h, itc[h] - reverseItc[h]]));
  const payable = Object.fromEntries(HEADS.map((h) => [h, outward[h] - itc[h]]));
  return {
    month: range.month,
    outward, zeroRated, reverseCharge: reverse,
    itc: { reverseCharge: reverseItc, other: otherItc, total: itc },
    // Forward-charge tax less input credit, head by head (below zero: credit to carry forward).
    netPaise: payable,
    toPayPaise: Object.fromEntries(HEADS.map((h) => [h, Math.max(payable[h], 0)])),
    carryForwardPaise: Object.fromEntries(HEADS.map((h) => [h, Math.max(-payable[h], 0)])),
    reverseChargeCashPaise: Object.fromEntries(HEADS.map((h) => [h, reverse[h]])),
  };
}

// GET /erp/books/itc?month — the input tax register: purchase bills, debit notes and expenses with GST.
async function itcRegister(req, { month } = {}) {
  const range = monthRange(month);
  await books.syncBooks(orgOf(req));
  const organizationId = orgOf(req);
  const [bills, ledgers] = await Promise.all([
    PurchaseBill.find({ organizationId, status: { $ne: 'cancelled' }, billDate: { $gte: range.start, $lt: range.end } }).sort({ billDate: 1, number: 1 }).lean(),
    AccountLedger.find({ organizationId, systemKey: { $in: ['input_igst', 'input_cgst', 'input_sgst'] } }).select('systemKey').lean(),
  ]);
  const rows = bills.map((b) => {
    const sign = b.kind === 'debit_note' ? -1 : 1;
    return {
      kind: b.kind, date: day(b.billDate), number: b.number, supplierInvoiceNo: b.supplierInvoiceNo || '', party: b.supplier?.name || '', gstin: b.supplier?.gstin || '',
      taxablePaise: sign * (b.totals?.taxablePaise || 0), igstPaise: sign * (b.totals?.igstPaise || 0), cgstPaise: sign * (b.totals?.cgstPaise || 0), sgstPaise: sign * (b.totals?.sgstPaise || 0),
      itcEligible: b.itcEligible !== false, reverseCharge: Boolean(b.reverseCharge),
    };
  });
  // Expenses and other entries with input tax (entered in the books).
  const head = new Map(ledgers.map((l) => [String(l._id), `${l.systemKey.replace('input_', '')}Paise`]));
  const vouchers = await Voucher.find({ organizationId, status: 'posted', 'source.kind': 'manual', date: { $gte: range.start, $lt: range.end }, 'lines.ledgerId': { $in: ledgers.map((l) => l._id) } }).sort({ date: 1 }).lean();
  for (const v of vouchers) {
    const r = { kind: 'expense', date: day(v.date), number: v.number, supplierInvoiceNo: v.reference || '', party: v.narration || '', gstin: '', taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0, itcEligible: true, reverseCharge: false };
    for (const l of v.lines) {
      const h = head.get(String(l.ledgerId));
      if (h) r[h] += l.debitPaise - l.creditPaise;
      else if (l.debitPaise) r.taxablePaise += l.debitPaise;
    }
    rows.push(r);
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const claim = rows.filter((r) => r.itcEligible);
  const total = (field) => claim.reduce((s, r) => s + r[field], 0);
  return { month: range.month, rows, totals: { taxablePaise: total('taxablePaise'), igstPaise: total('igstPaise'), cgstPaise: total('cgstPaise'), sgstPaise: total('sgstPaise') } };
}

const cell = (value) => {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const rs = (paise) => (Number(paise || 0) / 100).toFixed(2);
const TABLES = {
  b2b: [['GSTIN of recipient', 'Receiver name', 'Invoice number', 'Invoice date', 'Invoice value', 'Place of supply', 'Reverse charge', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST'],
    (r) => [r.gstin, r.name, r.number, r.date, rs(r.valuePaise), r.placeOfSupply, r.reverseCharge, r.ratePct, rs(r.taxablePaise), rs(r.igstPaise), rs(r.cgstPaise), rs(r.sgstPaise)]],
  b2cl: [['Invoice number', 'Invoice date', 'Invoice value', 'Place of supply', 'Rate', 'Taxable value', 'IGST'],
    (r) => [r.number, r.date, rs(r.valuePaise), r.placeOfSupply, r.ratePct, rs(r.taxablePaise), rs(r.igstPaise)]],
  b2cs: [['Type', 'Place of supply', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST'],
    (r) => ['OE', r.placeOfSupply, r.ratePct, rs(r.taxablePaise), rs(r.igstPaise), rs(r.cgstPaise), rs(r.sgstPaise)]],
  cdnr: [['GSTIN of recipient', 'Receiver name', 'Note number', 'Note date', 'Note type', 'Original invoice', 'Place of supply', 'Note value', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST'],
    (r) => [r.gstin, r.name, r.number, r.date, r.noteType, r.originalNumber, r.placeOfSupply, rs(r.valuePaise), r.ratePct, rs(r.taxablePaise), rs(r.igstPaise), rs(r.cgstPaise), rs(r.sgstPaise)]],
  cdnur: [['UR type', 'Note number', 'Note date', 'Original invoice', 'Place of supply', 'Note value', 'Rate', 'Taxable value', 'IGST'],
    (r) => [r.type, r.number, r.date, r.originalNumber, r.placeOfSupply, rs(r.valuePaise), r.ratePct, rs(r.taxablePaise), rs(r.igstPaise)]],
  exp: [['Export type', 'Invoice number', 'Invoice date', 'Invoice value', 'Taxable value'],
    (r) => ['WOPAY', r.number, r.date, rs(r.valuePaise), rs(r.taxablePaise)]],
  hsn: [['HSN', 'UQC', 'Total quantity', 'Total value', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST'],
    (r) => [r.hsnSac, r.unit, r.quantity, rs(r.valuePaise), r.ratePct, rs(r.taxablePaise), rs(r.igstPaise), rs(r.cgstPaise), rs(r.sgstPaise)]],
};

// GET /erp/books/gstr1.csv?month&table — one of GSTR-1's tables as a spreadsheet.
async function gstr1Csv(req, { month, table = 'b2b' } = {}) {
  const data = await gstr1(req, { month });
  const [head, toRow] = TABLES[table];
  const rows = [head, ...data[table].map(toRow)];
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

module.exports = { gstr1, gstr3b, itcRegister, gstr1Csv, monthRange, TABLES: Object.keys(TABLES) };
