const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D157): how much of a product is in a godown now (per batch for products that keep
// batches; batchNo '' for the others), kept up to date with every line of the stock ledger.
// Product.stockQty stays the total over every godown, so the CRM's pages read it as before.
const stockBalanceSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    productId: { type: ObjectId, ref: 'Product', required: true },
    godownId: { type: ObjectId, ref: 'Godown', required: true },
    batchNo: { type: String, default: '' },
    expiry: { type: Date },
    quantity: { type: Number, default: 0 },
  },
  { timestamps: true },
);

stockBalanceSchema.index({ organizationId: 1, productId: 1, godownId: 1, batchNo: 1 }, { unique: true });
stockBalanceSchema.index({ organizationId: 1, godownId: 1, quantity: 1 });
stockBalanceSchema.index({ organizationId: 1, expiry: 1 }, { partialFilterExpression: { expiry: { $type: 'date' } } });

module.exports = mongoose.model('StockBalance', stockBalanceSchema);
