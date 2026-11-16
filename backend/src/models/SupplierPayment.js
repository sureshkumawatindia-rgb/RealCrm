const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D158; docs/ERP.md section 5): money the company paid a supplier, and the bills it
// settles (the oldest due first, unless chosen); what is left over stays as an advance.
const SUPPLIER_PAYMENT_MODES = Object.freeze(['cash', 'bank', 'upi', 'cheque', 'other']);

const supplierPaymentSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    number: { type: String, required: true },
    financialYear: { type: String, required: true },
    supplierId: { type: ObjectId, ref: 'Supplier', required: true },
    supplierName: { type: String, default: '' },
    paidAt: { type: Date, required: true },
    amountPaise: { type: Number, min: 1, required: true },
    mode: { type: String, enum: SUPPLIER_PAYMENT_MODES, default: 'bank' },
    reference: { type: String, trim: true, maxlength: 80, default: '' }, // UTR, cheque number …
    forBillIds: { type: [{ type: ObjectId, ref: 'PurchaseBill' }], default: [] }, // the bills chosen: settled first
    // Worked out (purchaseService.settle): the bills it settled (opening: the opening balance), and what
    // is left over as an advance, set against the next bills as they come.
    allocations: { type: [{ _id: false, billId: { type: ObjectId, ref: 'PurchaseBill' }, billNumber: String, opening: Boolean, amountPaise: Number }], default: [] },
    advancePaise: { type: Number, default: 0 },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
    status: { type: String, enum: ['done', 'cancelled'], default: 'done' },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

supplierPaymentSchema.index({ organizationId: 1, number: 1 }, { unique: true });
supplierPaymentSchema.index({ organizationId: 1, supplierId: 1, paidAt: -1 });

module.exports = mongoose.model('SupplierPayment', supplierPaymentSchema);
module.exports.SUPPLIER_PAYMENT_MODES = SUPPLIER_PAYMENT_MODES;
