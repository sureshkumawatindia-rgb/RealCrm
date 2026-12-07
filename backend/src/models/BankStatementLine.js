const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP → Accounts (D160; docs/ERP.md section 7): a line of a bank statement (a CSV the bank
// gave), for reconciling the bank ledger: matched with the voucher line it is (the same amount on
// the same side, a few days apart), or a voucher made for it (bank charges, interest), or set aside.
const bankStatementLineSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    ledgerId: { type: ObjectId, ref: 'AccountLedger', required: true }, // the bank's ledger
    date: { type: Date, required: true },
    description: { type: String, trim: true, maxlength: 300, default: '' },
    reference: { type: String, trim: true, maxlength: 80, default: '' },
    amountPaise: { type: Number, required: true }, // + money in (deposit), − money out (withdrawal)
    balancePaise: { type: Number },
    key: { type: String, required: true }, // the same line imported twice is one line
    status: { type: String, enum: ['open', 'matched', 'ignored'], default: 'open' },
    voucherId: { type: ObjectId, ref: 'Voucher' },
    voucherLineId: { type: ObjectId },
    matchedAt: { type: Date },
  },
  { timestamps: true },
);

bankStatementLineSchema.index({ organizationId: 1, ledgerId: 1, key: 1 }, { unique: true });
bankStatementLineSchema.index({ organizationId: 1, ledgerId: 1, date: 1 });
bankStatementLineSchema.index({ organizationId: 1, voucherLineId: 1 }, { unique: true, partialFilterExpression: { voucherLineId: { $type: 'objectId' } } });

module.exports = mongoose.model('BankStatementLine', bankStatementLineSchema);
