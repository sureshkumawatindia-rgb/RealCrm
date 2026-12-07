const mongoose = require('mongoose');
const { GROUP_KEYS } = require('../constants/accountGroups');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP → Accounts (D160; docs/ERP.md section 7): a ledger of the chart of accounts, in one
// of Tally's groups. The company's own (systemKey: cash, bank, sales, the GST ledgers …) are made
// once; a customer's and a supplier's (party) when their first document posts; the rest are the
// company's (rent, salaries, a loan …). Its balance comes from the vouchers; openingPaise is what
// it had when the books began (debit +, credit −).
const accountLedgerSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    group: { type: String, enum: GROUP_KEYS, required: true },
    systemKey: { type: String },
    party: {
      kind: { type: String, enum: ['customer', 'supplier'] },
      contactId: { type: ObjectId, ref: 'Contact' },
      supplierId: { type: ObjectId, ref: 'Supplier' },
    },
    gstin: { type: String, trim: true, uppercase: true, default: '' },
    stateCode: { type: String, default: '' },
    openingPaise: { type: Number, default: 0 },
    bank: {
      accountNumber: { type: String, trim: true, default: '' },
      ifsc: { type: String, trim: true, uppercase: true, default: '' },
      bankName: { type: String, trim: true, default: '' },
    },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

accountLedgerSchema.index({ organizationId: 1, group: 1, name: 1 });
accountLedgerSchema.index({ organizationId: 1, systemKey: 1 }, { unique: true, partialFilterExpression: { systemKey: { $type: 'string' } } });
accountLedgerSchema.index({ organizationId: 1, 'party.contactId': 1 }, { unique: true, partialFilterExpression: { 'party.contactId': { $type: 'objectId' } } });
accountLedgerSchema.index({ organizationId: 1, 'party.supplierId': 1 }, { unique: true, partialFilterExpression: { 'party.supplierId': { $type: 'objectId' } } });

module.exports = mongoose.model('AccountLedger', accountLedgerSchema);
