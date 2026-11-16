const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D159; docs/ERP.md section 6): a price list — wholesale, dealer, retail … Every
// product is at its selling price less the list's discount, unless the list names its own rate for
// it (items). A customer (Contact.priceListId) gets their list's prices on quotations, delivery
// challans and the counter bill; the default list is the counter's.
const priceListSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    discountPct: { type: Number, min: 0, max: 100, default: 0 }, // off the selling price (before GST)
    items: {
      type: [{ _id: false, productId: { type: ObjectId, ref: 'Product', required: true }, pricePaise: { type: Number, min: 0, required: true } }],
      default: [],
    },
    isDefault: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
    createdById: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

priceListSchema.index({ organizationId: 1, active: 1, name: 1 });
priceListSchema.index({ organizationId: 1 }, { unique: true, partialFilterExpression: { isDefault: true }, name: 'one_default_price_list' });

module.exports = mongoose.model('PriceList', priceListSchema);
