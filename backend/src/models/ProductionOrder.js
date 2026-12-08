const mongoose = require('mongoose');
const { otherCostSchema } = require('./BillOfMaterials');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP → Manufacturing (Phase 1F; D162; docs/ERP.md section 8): a production order — make a
// quantity of a product from its bill of materials. Planned: the materials it needs (the BOM's,
// for the quantity). Raw material issued out of a godown (stock kind consumption) puts it in
// progress. Finished: what was made comes into a godown (production_in) at what it cost — the
// materials used (more issued, or what was left over back into stock: consumption_return), less the
// scrap that went into stock, plus the other costs — and that cost per unit is kept. Cancelled: the
// materials come back; a finished order undone takes what was made out again.
const PRODUCTION_STATUSES = Object.freeze(['planned', 'in_progress', 'completed', 'cancelled']);

const materialSchema = new mongoose.Schema(
  {
    productId: { type: ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    unit: { type: String, default: '' },
    plannedQty: { type: Number, min: 0, default: 0 }, // 0: added when it was issued
    issuedQty: { type: Number, min: 0, default: 0 }, // out of the godown so far
    returnedQty: { type: Number, min: 0, default: 0 }, // left over, back into stock
    valuePaise: { type: Number, default: 0 }, // what was used cost (once finished)
  },
  { _id: true },
);

const scrapSchema = new mongoose.Schema(
  {
    productId: { type: ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    unit: { type: String, default: '' },
    plannedQty: { type: Number, min: 0, default: 0 }, // the BOM's, for the quantity
    quantity: { type: Number, min: 0, default: 0 }, // into stock when finished
    unitValuePaise: { type: Number, min: 0, default: 0 },
    valuePaise: { type: Number, min: 0, default: 0 },
  },
  { _id: true },
);

const productionOrderSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    number: { type: String, required: true }, // PRD/26-27/0001
    financialYear: { type: String, required: true },
    productId: { type: ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true }, // the product's name then
    unit: { type: String, default: '' },
    bomId: { type: ObjectId, ref: 'BillOfMaterials' },
    bomName: { type: String, default: '' },
    plannedQty: { type: Number, min: 0, required: true },
    madeQty: { type: Number, min: 0, default: 0 },
    rejectedQty: { type: Number, min: 0, default: 0 }, // spoilt in making, not in stock
    plannedOn: { type: Date, required: true }, // the day it is to be made (may be ahead)
    startedAt: { type: Date }, // the first raw material issued
    completedAt: { type: Date }, // what was made came in
    materialGodownId: { type: ObjectId, ref: 'Godown', required: true },
    outputGodownId: { type: ObjectId, ref: 'Godown', required: true },
    materials: { type: [materialSchema], default: [] },
    scrap: { type: [scrapSchema], default: [] },
    otherCosts: { type: [otherCostSchema], default: [] },
    cost: {
      materialPaise: { type: Number, default: 0 },
      scrapPaise: { type: Number, default: 0 },
      otherPaise: { type: Number, default: 0 },
      totalPaise: { type: Number, default: 0 },
      unitCostPaise: { type: Number, default: 0 },
    },
    // What was made, for a product that keeps batches or serial numbers.
    batchNo: { type: String, trim: true, default: '' },
    expiry: { type: Date },
    serials: { type: [String], default: undefined },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    status: { type: String, enum: PRODUCTION_STATUSES, default: 'planned' },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

productionOrderSchema.index({ organizationId: 1, number: 1 }, { unique: true });
productionOrderSchema.index({ organizationId: 1, status: 1, plannedOn: -1 });
productionOrderSchema.index({ organizationId: 1, productId: 1, createdAt: -1 });
productionOrderSchema.index({ organizationId: 1, completedAt: -1 }, { partialFilterExpression: { completedAt: { $type: 'date' } } });

module.exports = mongoose.model('ProductionOrder', productionOrderSchema);
module.exports.PRODUCTION_STATUSES = PRODUCTION_STATUSES;
