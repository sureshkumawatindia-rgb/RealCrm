const mongoose = require('mongoose');

// agreem360 ERP (D157; docs/ERP.md): a place where stock is kept — a godown, a shop, a factory
// store. Every company with ERP has one default godown ("Main godown", made when ERP's stock is
// first used); a godown is archived, never deleted, and only when nothing is left in it.
const godownSchema = new mongoose.Schema(
  {
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    code: { type: String, trim: true, uppercase: true, maxlength: 12, default: '' },
    address: { type: String, trim: true, maxlength: 300, default: '' },
    isDefault: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

godownSchema.index({ organizationId: 1, active: 1, name: 1 });
// One default godown per company (two first uses at once: the second finds the first).
godownSchema.index({ organizationId: 1 }, { unique: true, partialFilterExpression: { isDefault: true }, name: 'one_default_godown' });

module.exports = mongoose.model('Godown', godownSchema);
