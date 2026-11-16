const mongoose = require('mongoose');
const { purchaseLineSchema, supplierSnapshotSchema } = require('./schemas/purchaseParts');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D158; docs/ERP.md section 5): goods that arrived from a supplier into a godown —
// against a purchase order (part of it, or all) or without one. Each line is a "receipt" line in
// the stock ledger at its rate before GST (the input tax is claimed, not stock's cost). A bill
// later names the receipts it covers (billId), so goods are never billed twice.
const goodsReceiptSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    number: { type: String, required: true },
    financialYear: { type: String, required: true },
    supplierId: { type: ObjectId, ref: 'Supplier', required: true },
    supplier: { type: supplierSnapshotSchema, default: () => ({}) },
    purchaseOrderId: { type: ObjectId, ref: 'PurchaseOrder' },
    purchaseOrderNumber: { type: String, default: '' },
    godownId: { type: ObjectId, ref: 'Godown', required: true },
    receivedAt: { type: Date, required: true },
    supplierChallan: { type: String, trim: true, maxlength: 60, default: '' }, // their delivery challan / invoice number
    items: { type: [purchaseLineSchema], default: [] },
    valuePaise: { type: Number, default: 0 }, // at the rates before GST
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    status: { type: String, enum: ['received', 'cancelled'], default: 'received' },
    billId: { type: ObjectId, ref: 'PurchaseBill' },
    madeByBill: { type: Boolean, default: false }, // made with its bill (the goods and the bill came together)
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

goodsReceiptSchema.index({ organizationId: 1, number: 1 }, { unique: true });
goodsReceiptSchema.index({ organizationId: 1, receivedAt: -1 });
goodsReceiptSchema.index({ organizationId: 1, purchaseOrderId: 1 });
goodsReceiptSchema.index({ organizationId: 1, supplierId: 1, billId: 1 });

module.exports = mongoose.model('GoodsReceipt', goodsReceiptSchema);
