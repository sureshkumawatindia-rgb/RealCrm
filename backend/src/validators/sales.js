const Joi = require('joi');
const { GSTIN_PATTERN } = require('../utils/gstin');
const { CHALLAN_PURPOSES, CHALLAN_STATUSES } = require('../models/DeliveryChallan');

// agreem360 ERP → Sales (D159; docs/ERP.md section 6): price lists, the counter bill, delivery
// challans and sales returns.
const objectId = Joi.string().hex().length(24);
const day = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).messages({ 'string.pattern.base': 'Choose a date.' });
const paise = Joi.number().integer().min(0).max(1e12);
const text = (max) => Joi.string().trim().max(max).allow('');
const page = Joi.number().integer().min(1).max(1000).default(1);
const limit = Joi.number().integer().min(1).max(100).default(50);
const quantity = Joi.number().greater(0).max(1e9);
const serials = Joi.array().items(Joi.string().trim().min(1).max(60)).max(1000);
const ids = Joi.string().pattern(/^[a-f0-9]{24}(,[a-f0-9]{24}){0,99}$/i);

const party = Joi.object({
  name: text(120), company: text(120), phone: text(20), gstin: Joi.string().trim().uppercase().pattern(GSTIN_PATTERN).allow('')
    .messages({ 'string.pattern.base': 'GSTIN must be 15 characters, for example 08ABCDE1234F1Z5' }),
  address: text(400), city: text(80), state: text(60), stateCode: text(40), postalCode: Joi.string().trim().pattern(/^\d{6}$/).allow('').messages({ 'string.pattern.base': 'A PIN code has 6 digits.' }),
});

const saleLine = Joi.object({
  productId: objectId, name: text(200), hsnSac: Joi.string().trim().pattern(/^[0-9]{0,8}$/).allow(''), unit: text(20), quantity: quantity.required(),
  unitPricePaise: paise, discountPct: Joi.number().min(0).max(100), gstRatePct: Joi.number().min(0).max(100), batchNo: text(40), serials,
});

module.exports = {
  priceListCreate: Joi.object({ name: Joi.string().trim().min(1).max(60).required(), discountPct: Joi.number().min(0).max(100).default(0), notes: text(500), isDefault: Joi.boolean() }),
  priceListUpdate: Joi.object({ name: Joi.string().trim().min(1).max(60), discountPct: Joi.number().min(0).max(100), notes: text(500), isDefault: Joi.boolean(), active: Joi.boolean() }).min(1),
  priceListItem: Joi.object({ productId: objectId.required(), pricePaise: paise.allow(null).required() }),
  priceListCustomer: Joi.object({ contactId: objectId.required(), on: Joi.boolean().required() }),
  priceListFor: Joi.object({ contactId: objectId, leadId: objectId }),

  products: Joi.object({ q: text(100), code: Joi.string().trim().max(60).allow(''), ids, priceListId: objectId, limit: Joi.number().integer().min(1).max(20).default(10) }),
  customers: Joi.object({ q: text(100), limit: Joi.number().integer().min(1).max(20).default(10) }),

  counter: Joi.object({
    customer: party.keys({ contactId: objectId }),
    godownId: objectId, priceListId: objectId, inclusive: Joi.boolean(),
    items: Joi.array().items(saleLine).min(1).max(200).required(),
    payment: Joi.object({
      amountPaise: paise.default(0), method: Joi.string().valid('cash', 'upi', 'card', 'bank_transfer', 'cheque', 'other').default('cash'), reference: text(80),
    }),
  }),
  counterList: Joi.object({ page, limit: Joi.number().integer().min(1).max(50).default(20) }),

  challanCreate: Joi.object({
    contactId: objectId, party, purpose: Joi.string().valid(...CHALLAN_PURPOSES).default('supply'), godownId: objectId, challanDate: day,
    items: Joi.array().items(saleLine.keys({ productId: objectId.required() })).min(1).max(200).required(),
    transport: Joi.object({ transporter: text(80), vehicleNumber: text(20), lrNumber: text(40) }), notes: text(1000),
  }),
  challanReturn: Joi.object({
    items: Joi.array().items(Joi.object({ lineId: objectId.required(), quantity: Joi.number().min(0).max(1e9).required(), serials })).min(1).max(200).required(),
    date: day, note: text(300),
  }),
  challanInvoice: Joi.object({ billTo: party }),
  challanList: Joi.object({
    q: text(100), status: Joi.string().valid(...CHALLAN_STATUSES, 'out'), purpose: Joi.string().valid(...CHALLAN_PURPOSES), from: day, to: day, page, limit,
  }),
  reason: Joi.object({ reason: text(300) }),

  returnInvoices: Joi.object({ q: text(100), limit: Joi.number().integer().min(1).max(50).default(20) }),
  returnCreate: Joi.object({
    invoiceId: objectId.required(),
    lines: Joi.array().items(Joi.object({ index: Joi.number().integer().min(0).max(500).required(), quantity: Joi.number().min(0).max(1e9).required(), serials })).min(1).max(200).required(),
    restock: Joi.boolean().default(true), godownId: objectId, reason: text(300),
  }),
  returnList: Joi.object({ q: text(100), from: day, to: day, page, limit }),
};
