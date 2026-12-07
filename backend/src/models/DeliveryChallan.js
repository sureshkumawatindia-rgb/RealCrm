const mongoose = require('mongoose');
const { partySchema } = require('./schemas/documentParts');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D159; docs/ERP.md section 6): goods that leave a godown without a tax invoice (GST
// Rule 55) — sent ahead of the bill, on approval, for job work, or for another reason. Its lines go
// out of stock (kind challan_out); what comes back goes in again (challan_in, the same batches and
// pieces); what the customer keeps (sent ahead or on approval) becomes an order with its tax
// invoice, and the challan is closed.
const CHALLAN_PURPOSES = Object.freeze(['supply', 'approval', 'job_work', 'other']);
const CHALLAN_STATUSES = Object.freeze(['open', 'partly_returned', 'returned', 'invoiced', 'cancelled']);

const challanLineSchema = new mongoose.Schema(
  {
    productId: { type: ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    hsnSac: { type: String, default: '' },
    unit: { type: String, default: '' },
    factor: { type: Number, default: 1 }, // how many of the product's own unit one of this unit is
    quantity: { type: Number, min: 0, required: true },
    unitPricePaise: { type: Number, min: 0, default: 0 }, // its value per unit, before GST
    gstRatePct: { type: Number, min: 0, max: 100, default: 0 },
    taxablePaise: { type: Number, default: 0 },
    returnedQty: { type: Number, default: 0 }, // came back
    invoicedQty: { type: Number, default: 0 }, // kept by the customer, on the invoice
  },
  { _id: true },
);

const deliveryChallanSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    number: { type: String, required: true }, // DC/26-27/0001
    financialYear: { type: String, required: true },
    challanDate: { type: Date, required: true },
    purpose: { type: String, enum: CHALLAN_PURPOSES, default: 'supply' },
    contactId: { type: ObjectId, ref: 'Contact' },
    party: { type: partySchema, default: () => ({}) }, // the consignee as they were on the challan
    godownId: { type: ObjectId, ref: 'Godown', required: true },
    items: { type: [challanLineSchema], default: [] },
    valuePaise: { type: Number, default: 0 },
    transport: {
      transporter: { type: String, trim: true, maxlength: 80, default: '' },
      vehicleNumber: { type: String, trim: true, maxlength: 20, default: '' },
      lrNumber: { type: String, trim: true, maxlength: 40, default: '' },
    },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    status: { type: String, enum: CHALLAN_STATUSES, default: 'open' },
    orderId: { type: ObjectId, ref: 'Order' }, // what the customer kept, invoiced
    orderNumber: { type: String, default: '' },
    // D160: when the kept goods were invoiced, and what they cost (the books count goods out on a
    // challan as the company's stock until then).
    invoicedAt: { type: Date },
    invoicedCostPaise: { type: Number, default: 0 },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

deliveryChallanSchema.index({ organizationId: 1, number: 1 }, { unique: true });
deliveryChallanSchema.index({ organizationId: 1, challanDate: -1 });
deliveryChallanSchema.index({ organizationId: 1, status: 1, challanDate: -1 });
deliveryChallanSchema.index({ organizationId: 1, orderId: 1 }, { partialFilterExpression: { orderId: { $type: 'objectId' } } });

module.exports = mongoose.model('DeliveryChallan', deliveryChallanSchema);
module.exports.CHALLAN_PURPOSES = CHALLAN_PURPOSES;
module.exports.CHALLAN_STATUSES = CHALLAN_STATUSES;
