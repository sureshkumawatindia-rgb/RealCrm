const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D157; docs/ERP.md): the stock ledger. Every movement of stock is one line, in the
// product's own (base) unit: + in, − out. Lines are never changed or deleted; a mistake is undone
// by a reversing line (reverses / reversedBy). Each line carries its value at the moment it was
// made (weighted average cost), so the ledger is also the stock's value history.
const STOCK_MOVE_KINDS = Object.freeze([
  'opening', // stock a company already had when it started (or a product's first quantity)
  'adjust_in', 'adjust_out', // found, damaged, counted, a sample, used in the business …
  'transfer_in', 'transfer_out', // from one godown to another (two lines, one group)
  'sale', 'sale_return', // a dispatched order, and stock coming back when it is undone
  'receipt', 'purchase_return', // goods received from a supplier (1C)
  'challan_out', 'challan_in', // sent on a delivery challan, and back on it (1D)
  'production_in', 'consumption', // made (and its scrap), and raw material used (1F, D162)
  'consumption_return', // raw material left over, back from making (D162)
  'production_undo', // what was made, out again: its production order undone (D162)
  'reconcile', // stock changed while ERP was off, brought into the ledger
  'revalue', // no quantity: stock that had no cost gets one (its buying rate, given for the first time)
]);
const ADJUST_REASONS = Object.freeze(['count', 'damage', 'expired', 'sample', 'own_use', 'found', 'other']);

const stockMoveSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    productId: { type: ObjectId, ref: 'Product', required: true },
    godownId: { type: ObjectId, ref: 'Godown', required: true },
    kind: { type: String, enum: STOCK_MOVE_KINDS, required: true },
    quantity: { type: Number, required: true }, // base unit, signed
    unitCostPaise: { type: Number, default: 0 },
    valuePaise: { type: Number, default: 0 }, // signed, = quantity × unit cost (rounded)
    // Batches (pharma, food …) and serial numbers (electronics …), for products that keep them.
    batchNo: { type: String, trim: true, default: '' },
    expiry: { type: Date },
    serials: { type: [String], default: undefined },
    // What it was typed as, when not in the base unit (e.g. 2 box = 24 pcs).
    entered: { quantity: Number, unit: String },
    at: { type: Date, required: true, default: Date.now }, // when it happened
    ref: {
      kind: { type: String, enum: ['opening', 'adjustment', 'transfer', 'count', 'order', 'reconcile', 'revalue', 'purchase', 'production', 'challan', 'return'] },
      id: { type: ObjectId },
      number: { type: String, default: '' },
    },
    group: { type: ObjectId }, // the lines entered together (a transfer's pair, a count)
    reason: { type: String, enum: ADJUST_REASONS },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    reverses: { type: ObjectId, ref: 'StockMove' },
    // An out line: how much of it came back since (a challan's goods, a customer's return, D159);
    // an in line that brings part of an out line back: which one (returnOf).
    returnedQty: { type: Number, default: 0 },
    returnOf: { type: ObjectId, ref: 'StockMove' },
    reversedBy: { type: ObjectId, ref: 'StockMove' },
    byMemberId: { type: ObjectId, ref: 'OrganizationMember' },
    byName: { type: String, default: '' },
  },
  { timestamps: true },
);

stockMoveSchema.index({ organizationId: 1, productId: 1, at: 1, _id: 1 });
stockMoveSchema.index({ organizationId: 1, at: -1, _id: -1 });
stockMoveSchema.index({ organizationId: 1, 'ref.kind': 1, 'ref.id': 1 });
stockMoveSchema.index({ organizationId: 1, group: 1 }, { sparse: true });

module.exports = mongoose.model('StockMove', stockMoveSchema);
module.exports.STOCK_MOVE_KINDS = STOCK_MOVE_KINDS;
module.exports.ADJUST_REASONS = ADJUST_REASONS;
