const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// The parts the ERP's purchase documents share (D158): a priced line (utils/gst.js priceLine) and
// the supplier as it was on the document.
const purchaseLineSchema = new mongoose.Schema(
  {
    productId: { type: ObjectId, ref: 'Product' }, // none: a line that is not stock (freight, a service)
    name: { type: String, required: true, trim: true },
    hsnSac: { type: String, trim: true, default: '' },
    unit: { type: String, trim: true, default: '' },
    quantity: { type: Number, min: 0, required: true },
    unitPricePaise: { type: Number, min: 0, required: true }, // before GST
    discountType: { type: String, enum: ['amount', 'percent'], default: 'percent' },
    discountValue: { type: Number, min: 0, default: 0 },
    gstRatePct: { type: Number, min: 0, max: 100, default: 0 },
    subtotalPaise: { type: Number, default: 0 },
    discountPaise: { type: Number, default: 0 },
    taxablePaise: { type: Number, default: 0 },
    cgstPaise: { type: Number, default: 0 },
    sgstPaise: { type: Number, default: 0 },
    igstPaise: { type: Number, default: 0 },
    taxPaise: { type: Number, default: 0 },
    totalPaise: { type: Number, default: 0 },
    receivedQty: { type: Number, default: 0 }, // a purchase order's line: how much came in so far
    poLineId: { type: ObjectId }, // a receipt's or bill's line: the purchase order line it fills
    // A goods receipt's or a return's line: the batch and pieces that came in or went back.
    batchNo: { type: String, trim: true, default: '' },
    expiry: { type: Date },
    serials: { type: [String], default: undefined },
  },
  { _id: true },
);

const supplierSnapshotSchema = new mongoose.Schema(
  {
    name: { type: String, default: '' },
    gstin: { type: String, default: '' },
    stateCode: { type: String, default: '' },
    state: { type: String, default: '' },
    address: { type: String, default: '' },
    city: { type: String, default: '' },
    phone: { type: String, default: '' },
    email: { type: String, default: '' },
  },
  { _id: false },
);

const purchaseTotalsSchema = new mongoose.Schema(
  {
    subtotalPaise: { type: Number, default: 0 },
    discountPaise: { type: Number, default: 0 },
    taxablePaise: { type: Number, default: 0 },
    cgstPaise: { type: Number, default: 0 },
    sgstPaise: { type: Number, default: 0 },
    igstPaise: { type: Number, default: 0 },
    taxPaise: { type: Number, default: 0 },
    roundOffPaise: { type: Number, default: 0 },
    grandTotalPaise: { type: Number, default: 0 },
  },
  { _id: false },
);

module.exports = { purchaseLineSchema, supplierSnapshotSchema, purchaseTotalsSchema };
