const mongoose = require('mongoose');

// agreem360 ERP (D158; docs/ERP.md section 5): a business the company buys from. It may also be a
// CRM customer (contactId): the two stay separate records, so the CRM's lists keep only customers.
const supplierSchema = new mongoose.Schema(
  {
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 }, // the business's name
    contactPerson: { type: String, trim: true, maxlength: 80, default: '' },
    phone: { type: String, trim: true, maxlength: 20, default: '' }, // +91… (WhatsApp too)
    email: { type: String, trim: true, lowercase: true, maxlength: 200, default: '' },
    gstin: { type: String, trim: true, uppercase: true, default: '' },
    stateCode: { type: String, trim: true, default: '' }, // from the GSTIN, else chosen
    address: { type: String, trim: true, maxlength: 400, default: '' },
    city: { type: String, trim: true, maxlength: 80, default: '' },
    postalCode: { type: String, trim: true, maxlength: 10, default: '' },
    creditDays: { type: Number, min: 0, max: 365, default: 0 }, // a bill is due this many days after its date
    openingBalancePaise: { type: Number, default: 0 }, // owed to it when ERP started (+), or paid ahead (−)
    // Worked out from its bills, debit notes and payments (purchaseService.settle), never typed:
    balancePaise: { type: Number, default: 0 }, // owed to it now (+), or paid ahead (−)
    duePaise: { type: Number, default: 0 }, // its bills (and opening balance) not settled yet
    creditPaise: { type: Number, default: 0 }, // paid ahead, or debit notes not set against a bill
    openingDuePaise: { type: Number, default: 0 }, // of the opening balance, still owed
    bank: {
      accountName: { type: String, trim: true, default: '' },
      accountNumber: { type: String, trim: true, default: '' },
      ifsc: { type: String, trim: true, uppercase: true, default: '' },
      upiId: { type: String, trim: true, default: '' },
    },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact' },
    active: { type: Boolean, default: true },
    createdById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

supplierSchema.index({ organizationId: 1, active: 1, name: 1 });
supplierSchema.index({ organizationId: 1, duePaise: -1 });
supplierSchema.index({ organizationId: 1, gstin: 1 }, { partialFilterExpression: { gstin: { $gt: '' } } });

module.exports = mongoose.model('Supplier', supplierSchema);
