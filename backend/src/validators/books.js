const Joi = require('joi');
const { GSTIN_PATTERN } = require('../utils/gstin');
const { GROUP_KEYS } = require('../constants/accountGroups');
const { VOUCHER_TYPES } = require('../models/Voucher');

// agreem360 ERP → Accounts (D160; docs/ERP.md section 7).
const objectId = Joi.string().hex().length(24);
const day = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).messages({ 'string.pattern.base': 'Choose a date.' });
const month = Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).messages({ 'string.pattern.base': 'Choose a month.' });
const text = (max) => Joi.string().trim().max(max).allow('');
const signedPaise = Joi.number().integer().min(-1e12).max(1e12);
const paise = Joi.number().integer().min(0).max(1e12);
const page = Joi.number().integer().min(1).max(1000).default(1);
const limit = Joi.number().integer().min(1).max(100).default(50);

const ledgerFields = {
  name: Joi.string().trim().min(1).max(100),
  group: Joi.string().valid(...GROUP_KEYS),
  openingPaise: signedPaise,
  gstin: Joi.string().trim().uppercase().pattern(GSTIN_PATTERN).allow('').messages({ 'string.pattern.base': 'GSTIN must be 15 characters, for example 08ABCDE1234F1Z5' }),
  notes: text(500),
  bank: Joi.object({
    accountNumber: Joi.string().trim().pattern(/^\d{6,20}$/).allow('').messages({ 'string.pattern.base': 'An account number has 6 to 20 digits.' }),
    ifsc: Joi.string().trim().uppercase().pattern(/^[A-Z]{4}0[A-Z0-9]{6}$/).allow('').messages({ 'string.pattern.base': 'IFSC is 11 characters, for example SBIN0001234' }),
    bankName: text(80),
  }),
};

module.exports = {
  ledgerList: Joi.object({ q: text(100), group: Joi.string().valid(...GROUP_KEYS), active: Joi.string().valid('true', 'false', 'all').default('true') }),
  ledgerCreate: Joi.object({ ...ledgerFields, name: ledgerFields.name.required(), group: ledgerFields.group.required() }),
  ledgerUpdate: Joi.object({ ...ledgerFields, active: Joi.boolean() }).min(1),
  period: Joi.object({ from: day, to: day }),
  asOf: Joi.object({ asOf: day }),
  outstanding: Joi.object({ kind: Joi.string().valid('customer', 'supplier').default('customer'), asOf: day }),
  month: Joi.object({ month }),
  gstr1Csv: Joi.object({ month, table: Joi.string().valid('b2b', 'b2cl', 'b2cs', 'cdnr', 'cdnur', 'exp', 'hsn').default('b2b') }),

  voucherCreate: Joi.object({
    type: Joi.string().valid('journal', 'contra', 'payment', 'receipt').required(), date: day, narration: text(500), reference: text(80),
    lines: Joi.array().items(Joi.object({ ledgerId: objectId.required(), debitPaise: paise.default(0), creditPaise: paise.default(0), note: text(200) })).min(2).max(100).required(),
  }),
  expenseCreate: Joi.object({
    ledgerId: objectId.required(), paidFromId: objectId.required(), amountPaise: Joi.number().integer().min(1).max(1e12).required(),
    gstRatePct: Joi.number().min(0).max(100).default(0), interState: Joi.boolean().default(false), date: day, narration: text(500), reference: text(80),
  }),
  voucherList: Joi.object({
    from: day, to: day, type: Joi.string().valid(...VOUCHER_TYPES), ledgerId: objectId, q: text(100), status: Joi.string().valid('posted', 'cancelled', 'all').default('posted'), page, limit,
  }),
  reason: Joi.object({ reason: text(300) }),

  bankStatement: Joi.object({
    rows: Joi.array().items(Joi.object({
      date: day.required(), description: text(300), reference: text(80),
      amountPaise: Joi.number().integer().min(-1e12).max(1e12).invalid(0).required(), balancePaise: signedPaise,
    })).min(1).max(5000).required(),
  }),
  bankMatch: Joi.object({ voucherLineId: objectId.required() }),
  bankVoucher: Joi.object({ ledgerId: objectId.required(), narration: text(300) }),
};
