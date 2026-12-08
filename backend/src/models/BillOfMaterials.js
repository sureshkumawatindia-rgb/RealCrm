const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP → Manufacturing (Phase 1F; D162; docs/ERP.md section 8): a bill of materials — what
// it takes to make a product. It makes outputQty of the product (in the product's own unit) from its
// items (raw material, parts, packing — each in the item's own unit), leaving scrap or by-products
// (they go into stock at their value, which comes off the cost), with the other costs of making it
// (labour, power, job work …). A product may have more than one; one is its default. A product that is
// made can be an item of another (made first, in a production order of its own) — never of itself,
// directly or round about.
const bomItemSchema = new mongoose.Schema(
  {
    productId: { type: ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, min: 0, required: true }, // in the item's own unit, for outputQty
    note: { type: String, trim: true, maxlength: 120, default: '' },
  },
  { _id: true },
);

const bomScrapSchema = new mongoose.Schema(
  {
    productId: { type: ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, min: 0, required: true }, // expected, for outputQty
  },
  { _id: true },
);

const otherCostSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 60, required: true },
    amountPaise: { type: Number, min: 0, required: true },
  },
  { _id: false },
);

const billOfMaterialsSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    productId: { type: ObjectId, ref: 'Product', required: true }, // what it makes
    name: { type: String, trim: true, maxlength: 60, default: '' },
    outputQty: { type: Number, min: 0.001, required: true, default: 1 },
    items: { type: [bomItemSchema], default: [] },
    scrap: { type: [bomScrapSchema], default: [] },
    otherCosts: { type: [otherCostSchema], default: [] },
    isDefault: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

billOfMaterialsSchema.index({ organizationId: 1, productId: 1, active: 1 });
billOfMaterialsSchema.index({ organizationId: 1, 'items.productId': 1 });
// One default per product.
billOfMaterialsSchema.index({ organizationId: 1, productId: 1 }, { unique: true, partialFilterExpression: { isDefault: true }, name: 'one_default_bom' });

module.exports = mongoose.model('BillOfMaterials', billOfMaterialsSchema);
module.exports.otherCostSchema = otherCostSchema;
