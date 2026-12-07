const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP → Accounts (D160; docs/ERP.md section 7): one entry of the books, in double entry —
// its lines' debits equal their credits. A document posts its own voucher (source: a tax invoice, a
// credit note, a payment receipt, a purchase bill, a debit note, a payment to a supplier), kept in
// step with it; the rest are entered (journal, contra, payment, receipt — an expense is a payment).
// Cancelled vouchers stay, out of every report.
const VOUCHER_TYPES = Object.freeze(['sales', 'credit_note', 'receipt', 'purchase', 'debit_note', 'payment', 'journal', 'contra']);
const SOURCE_KINDS = Object.freeze(['invoice', 'credit_note', 'receipt', 'purchase_bill', 'debit_note', 'supplier_payment', 'manual']);

const lineSchema = new mongoose.Schema(
  {
    ledgerId: { type: ObjectId, ref: 'AccountLedger', required: true },
    debitPaise: { type: Number, min: 0, default: 0 },
    creditPaise: { type: Number, min: 0, default: 0 },
    // A party's line: the bill it is for (an invoice, a purchase bill), for what is outstanding.
    billId: { type: ObjectId },
    billNumber: { type: String, default: '' },
    note: { type: String, trim: true, maxlength: 200, default: '' },
  },
  { _id: true },
);

const voucherSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    type: { type: String, enum: VOUCHER_TYPES, required: true },
    number: { type: String, required: true },
    financialYear: { type: String, required: true },
    date: { type: Date, required: true },
    lines: { type: [lineSchema], default: [] },
    totalPaise: { type: Number, default: 0 }, // its debits (= its credits)
    partyLedgerId: { type: ObjectId, ref: 'AccountLedger' },
    narration: { type: String, trim: true, maxlength: 500, default: '' },
    reference: { type: String, trim: true, maxlength: 80, default: '' }, // a cheque or UTR number, a bill number
    source: {
      kind: { type: String, enum: SOURCE_KINDS, default: 'manual' },
      id: { type: ObjectId },
      number: { type: String, default: '' },
    },
    status: { type: String, enum: ['posted', 'cancelled'], default: 'posted' },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

voucherSchema.index({ organizationId: 1, 'source.kind': 1, 'source.id': 1 }, { unique: true, partialFilterExpression: { 'source.id': { $type: 'objectId' } } });
voucherSchema.index({ organizationId: 1, date: -1, _id: -1 });
voucherSchema.index({ organizationId: 1, 'lines.ledgerId': 1, date: 1 });
voucherSchema.index({ organizationId: 1, type: 1, number: 1 });

module.exports = mongoose.model('Voucher', voucherSchema);
module.exports.VOUCHER_TYPES = VOUCHER_TYPES;
module.exports.SOURCE_KINDS = SOURCE_KINDS;
