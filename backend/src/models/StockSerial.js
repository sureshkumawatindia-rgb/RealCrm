const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D157): one piece of a product that keeps serial numbers (a fan, a phone, a motor):
// where it is, and the ledger lines that brought it in and took it out.
const stockSerialSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    productId: { type: ObjectId, ref: 'Product', required: true },
    serial: { type: String, required: true, trim: true, maxlength: 60 },
    godownId: { type: ObjectId, ref: 'Godown', required: true },
    status: { type: String, enum: ['in', 'out'], default: 'in' },
    inMoveId: { type: ObjectId, ref: 'StockMove' },
    outMoveId: { type: ObjectId, ref: 'StockMove' },
  },
  { timestamps: true },
);

stockSerialSchema.index({ organizationId: 1, productId: 1, serial: 1 }, { unique: true });
stockSerialSchema.index({ organizationId: 1, productId: 1, godownId: 1, status: 1, createdAt: 1 });

module.exports = mongoose.model('StockSerial', stockSerialSchema);
