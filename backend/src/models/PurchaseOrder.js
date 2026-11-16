const mongoose = require('mongoose');
const { purchaseLineSchema, supplierSnapshotSchema, purchaseTotalsSchema } = require('./schemas/purchaseParts');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D158; docs/ERP.md section 5): what the company asks a supplier for, with GST as the
// supplier will charge it (same state: CGST + SGST; another state: IGST). Sent as a PDF link (on
// WhatsApp from the person's own phone); goods receipts against it fill its lines.
// closed: part of it came and the rest will not (closed by hand).
const PURCHASE_ORDER_STATUSES = Object.freeze(['open', 'sent', 'partly_received', 'received', 'closed', 'cancelled']);

const purchaseOrderSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    number: { type: String, required: true },
    financialYear: { type: String, required: true },
    supplierId: { type: ObjectId, ref: 'Supplier', required: true },
    supplier: { type: supplierSnapshotSchema, default: () => ({}) },
    godownId: { type: ObjectId, ref: 'Godown' }, // where the goods should come
    orderDate: { type: Date, required: true },
    expectedDate: { type: Date },
    interState: { type: Boolean, default: false },
    items: { type: [purchaseLineSchema], default: [] },
    totals: { type: purchaseTotalsSchema, default: () => ({}) },
    terms: { type: String, trim: true, maxlength: 2000, default: '' },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    status: { type: String, enum: PURCHASE_ORDER_STATUSES, default: 'open' },
    sentAt: { type: Date },
    cancelledAt: { type: Date },
    closedAt: { type: Date },
    cancelReason: { type: String, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

purchaseOrderSchema.index({ organizationId: 1, number: 1 }, { unique: true });
purchaseOrderSchema.index({ organizationId: 1, orderDate: -1 });
purchaseOrderSchema.index({ organizationId: 1, supplierId: 1, orderDate: -1 });

module.exports = mongoose.model('PurchaseOrder', purchaseOrderSchema);
module.exports.PURCHASE_ORDER_STATUSES = PURCHASE_ORDER_STATUSES;
