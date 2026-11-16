const mongoose = require('mongoose');
const { purchaseLineSchema, supplierSnapshotSchema, purchaseTotalsSchema } = require('./schemas/purchaseParts');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D158; docs/ERP.md section 5): a supplier's bill as the company records it (their
// number and date, the GST it carries — the input tax the company may claim), what is still owed on
// it, and its debit notes: goods sent back or an amount the supplier takes back (kind debit_note,
// against a bill or the supplier). A bill may bring its goods into a godown itself (a goods receipt
// made with it) or name the receipts it covers.
const PURCHASE_BILL_STATUSES = Object.freeze(['unpaid', 'partly_paid', 'paid', 'cancelled']);

const purchaseBillSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    kind: { type: String, enum: ['bill', 'debit_note'], required: true },
    number: { type: String, required: true }, // ours (PB/… or DN/…)
    financialYear: { type: String, required: true },
    supplierId: { type: ObjectId, ref: 'Supplier', required: true },
    supplier: { type: supplierSnapshotSchema, default: () => ({}) },
    supplierInvoiceNo: { type: String, trim: true, maxlength: 40, default: '' }, // theirs
    billDate: { type: Date, required: true }, // the supplier's invoice date (a debit note's own date)
    dueDate: { type: Date },
    interState: { type: Boolean, default: false },
    itcEligible: { type: Boolean, default: true }, // the GST on it can be claimed as input tax
    reverseCharge: { type: Boolean, default: false },
    items: { type: [purchaseLineSchema], default: [] },
    totals: { type: purchaseTotalsSchema, default: () => ({}) },
    // What is owed to the supplier for it: its total; under reverse charge the value before GST (the
    // company pays that GST to the government itself, and claims it back as input tax).
    payablePaise: { type: Number, default: 0 },
    purchaseOrderId: { type: ObjectId, ref: 'PurchaseOrder' },
    goodsReceiptIds: { type: [{ type: ObjectId, ref: 'GoodsReceipt' }], default: [] },
    // A bill: what its debit notes took back and what was paid on it (SupplierPayment allocations).
    debitedPaise: { type: Number, default: 0 },
    paidPaise: { type: Number, default: 0 },
    status: { type: String, enum: PURCHASE_BILL_STATUSES, default: 'unpaid' },
    // A debit note: the bill it is against (if any), why, and the goods that went back (godown).
    billId: { type: ObjectId, ref: 'PurchaseBill' },
    billNumber: { type: String, default: '' },
    reason: { type: String, trim: true, maxlength: 300, default: '' },
    godownId: { type: ObjectId, ref: 'Godown' },
    returnsGoods: { type: Boolean, default: false },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

purchaseBillSchema.index({ organizationId: 1, number: 1 }, { unique: true });
purchaseBillSchema.index({ organizationId: 1, kind: 1, billDate: -1 });
purchaseBillSchema.index({ organizationId: 1, supplierId: 1, kind: 1, status: 1, dueDate: 1 });

module.exports = mongoose.model('PurchaseBill', purchaseBillSchema);
module.exports.PURCHASE_BILL_STATUSES = PURCHASE_BILL_STATUSES;
