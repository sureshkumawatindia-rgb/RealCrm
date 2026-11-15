const mongoose = require('mongoose');
const softDelete = require('./plugins/softDelete');

// Catalog item. Prices are tax-exclusive integer paise (D1, D2); GST is a plain rate
// because the slabs change (2025) and are not hard-coded.
const productSchema = new mongoose.Schema(
  {
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true },
    sku: { type: String, trim: true, default: '' },
    category: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    unit: { type: String, trim: true, default: 'pcs' },
    hsnSac: { type: String, trim: true, default: '' },
    pricePaise: { type: Number, min: 0, default: 0 },
    gstRatePct: { type: Number, min: 0, max: 100, default: 0 },
    moq: { type: Number, min: 0 },
    stockQty: { type: Number, min: 0 },
    // agreem360 ERP (D157; docs/ERP.md): with ERP on, stockQty is the stock ledger's total over every
    // godown (services/inventoryService.js), never written by hand, and stockValuePaise its value at
    // the weighted average cost. The rest are the product's stock settings in ERP → Stock.
    stockValuePaise: { type: Number },
    purchasePricePaise: { type: Number, min: 0 }, // the usual buying rate, before GST
    reorderLevel: { type: Number, min: 0 },
    reorderQty: { type: Number, min: 0 },
    tracking: { type: String, enum: ['none', 'batch', 'serial'], default: 'none' },
    units: { type: [{ _id: false, name: { type: String, trim: true, maxlength: 20 }, factor: { type: Number, min: 0.001 } }], default: undefined },
    barcode: { type: String, trim: true, maxlength: 48, default: '' },
    lowStockAlertAt: { type: Date }, // the low-stock bell went; cleared when stock is back above the level
    images: { type: [String], default: [] },
    active: { type: Boolean, default: true },
    // The WhatsApp catalog (Phase 8C): include = shown to customers in WhatsApp; retailerId is the
    // id Meta knows it by (the SKU, else this product's id) as last sent; status of the last sync.
    catalog: {
      include: { type: Boolean, default: false },
      retailerId: { type: String },
      status: { type: String, enum: ['pending', 'synced', 'error', 'removed'] },
      error: { type: String, default: '' },
      syncedAt: { type: Date },
    },
    legacyIds: { type: [String], default: undefined },
    createdById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

productSchema.plugin(softDelete);
productSchema.index({ organizationId: 1, deletedAt: 1, active: 1, category: 1 });
productSchema.index({ organizationId: 1, name: 1 });
productSchema.index({ organizationId: 1, barcode: 1 }, { partialFilterExpression: { barcode: { $gt: '' } } });
productSchema.index({ organizationId: 1, legacyIds: 1 });
productSchema.index({ organizationId: 1, 'catalog.retailerId': 1 }, { sparse: true });

module.exports = mongoose.model('Product', productSchema);
