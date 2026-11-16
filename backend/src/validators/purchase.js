const Joi = require('joi');
const { GSTIN_PATTERN } = require('../utils/gstin');
const { PURCHASE_ORDER_STATUSES } = require('../models/PurchaseOrder');
const { PURCHASE_BILL_STATUSES } = require('../models/PurchaseBill');
const { SUPPLIER_PAYMENT_MODES } = require('../models/SupplierPayment');

// agreem360 ERP → Purchase (D158; docs/ERP.md section 5).
const objectId = Joi.string().hex().length(24);
const day = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).messages({ 'string.pattern.base': 'Choose a date.' });
const paise = Joi.number().integer().min(0).max(1e12);
const text = (max) => Joi.string().trim().max(max).allow('');
const page = Joi.number().integer().min(1).max(1000).default(1);
const limit = Joi.number().integer().min(1).max(100).default(50);
const reason = Joi.object({ reason: text(300) });

const supplierFields = {
  name: Joi.string().trim().min(1).max(120),
  contactPerson: text(80),
  phone: text(20),
  email: Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(200).allow(''),
  gstin: Joi.string().trim().uppercase().pattern(GSTIN_PATTERN).allow('')
    .messages({ 'string.pattern.base': 'GSTIN must be 15 characters, for example 08ABCDE1234F1Z5' }),
  stateCode: text(40),
  address: text(400),
  city: text(80),
  postalCode: Joi.string().trim().pattern(/^\d{6}$/).allow('').messages({ 'string.pattern.base': 'A PIN code has 6 digits.' }),
  creditDays: Joi.number().integer().min(0).max(365),
  openingBalancePaise: Joi.number().integer().min(-1e12).max(1e12),
  bank: Joi.object({
    accountName: text(120),
    accountNumber: Joi.string().trim().pattern(/^\d{6,20}$/).allow('').messages({ 'string.pattern.base': 'An account number has 6 to 20 digits.' }),
    ifsc: Joi.string().trim().uppercase().pattern(/^[A-Z]{4}0[A-Z0-9]{6}$/).allow('').messages({ 'string.pattern.base': 'IFSC is 11 characters, for example SBIN0001234' }),
    upiId: Joi.string().trim().pattern(/^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,64}$/).allow('').messages({ 'string.pattern.base': 'A UPI ID looks like name@bank.' }),
  }),
  notes: text(1000),
};

// A line of a purchase document: a product (its details fill the rest), or a line of its own.
const line = Joi.object({
  productId: objectId,
  name: text(200),
  hsnSac: Joi.string().trim().pattern(/^[0-9]{0,8}$/).allow('').messages({ 'string.pattern.base': 'HSN/SAC is up to 8 digits.' }),
  unit: text(20),
  quantity: Joi.number().greater(0).max(1e9).required(),
  unitPricePaise: paise,
  discountType: Joi.string().valid('percent', 'amount'),
  discountValue: Joi.number().min(0).max(1e12),
  gstRatePct: Joi.number().min(0).max(100),
  poLineId: objectId,
  batchNo: text(40),
  expiry: Joi.date().iso().allow(null),
  serials: Joi.array().items(Joi.string().trim().min(1).max(60)).max(1000),
});
const lines = Joi.array().items(line).min(1).max(200);

module.exports = {
  supplierCreate: Joi.object({ ...supplierFields, contactId: objectId }).or('name', 'contactId'),
  supplierUpdate: Joi.object({ ...supplierFields, active: Joi.boolean() }).min(1),
  supplierList: Joi.object({ q: text(100), status: Joi.string().valid('active', 'archived', 'due', 'all').default('active'), page, limit }),
  ledger: Joi.object({ from: day, to: day }),
  products: Joi.object({
    q: text(100), code: Joi.string().trim().max(60).allow(''), limit: Joi.number().integer().min(1).max(20).default(10),
    ids: Joi.string().pattern(/^[a-f0-9]{24}(,[a-f0-9]{24}){0,99}$/i), // the products of a document's lines
  }),

  orderCreate: Joi.object({
    supplierId: objectId.required(), godownId: objectId, orderDate: day, expectedDate: day, items: lines.required(), terms: text(2000), notes: text(1000),
  }),
  orderUpdate: Joi.object({
    supplierId: objectId, godownId: objectId.allow(null, ''), orderDate: day, expectedDate: day.allow(null, ''), items: lines, terms: text(2000), notes: text(1000),
  }).min(1),
  orderSend: Joi.object({ lang: Joi.string().valid('en', 'hi').default('en') }),
  orderList: Joi.object({
    q: text(100), status: Joi.string().valid(...PURCHASE_ORDER_STATUSES, 'pending'), supplierId: objectId, from: day, to: day, page, limit,
  }),
  reason,

  receiptCreate: Joi.object({
    purchaseOrderId: objectId, supplierId: objectId, godownId: objectId, receivedOn: day, supplierChallan: text(60), notes: text(1000),
    items: Joi.array().items(line.keys({ quantity: Joi.number().greater(0).max(1e9).required() })).min(1).max(200).required(),
  }).or('purchaseOrderId', 'supplierId'),
  receiptList: Joi.object({
    q: text(100), supplierId: objectId, purchaseOrderId: objectId, status: Joi.string().valid('received', 'cancelled'), unbilled: Joi.boolean(), from: day, to: day, page, limit,
  }),

  billCreate: Joi.object({
    supplierId: objectId.required(),
    supplierInvoiceNo: Joi.string().trim().min(1).max(40).required().messages({ 'string.empty': 'Enter the supplier\'s bill number.', 'any.required': 'Enter the supplier\'s bill number.' }),
    billDate: day.required(), dueDate: day, purchaseOrderId: objectId, goodsReceiptIds: Joi.array().items(objectId).max(50),
    receiveGoods: Joi.boolean(), godownId: objectId, receivedOn: day, items: lines.required(), interState: Joi.boolean(), itcEligible: Joi.boolean(),
    reverseCharge: Joi.boolean(), roundOffPaise: Joi.number().integer().min(-100).max(100), notes: text(1000),
  }),
  billUpdate: Joi.object({ supplierInvoiceNo: Joi.string().trim().min(1).max(40), dueDate: day, itcEligible: Joi.boolean(), notes: text(1000) }).min(1),
  billList: Joi.object({
    kind: Joi.string().valid('bill', 'debit_note').default('bill'), status: Joi.string().valid(...PURCHASE_BILL_STATUSES, 'due', 'overdue'),
    supplierId: objectId, q: text(100), from: day, to: day, page, limit,
  }),
  register: Joi.object({ from: day, to: day }),

  debitNoteCreate: Joi.object({
    supplierId: objectId.required(), billId: objectId, date: day, reason: text(300), returnsGoods: Joi.boolean(), godownId: objectId,
    items: lines.required(), interState: Joi.boolean(), itcEligible: Joi.boolean(), roundOffPaise: Joi.number().integer().min(-100).max(100), notes: text(1000),
  }),

  paymentCreate: Joi.object({
    supplierId: objectId.required(), amountPaise: Joi.number().integer().min(1).max(1e12).required(), paidOn: day,
    mode: Joi.string().valid(...SUPPLIER_PAYMENT_MODES).default('bank'), reference: text(80), billIds: Joi.array().items(objectId).max(100), notes: text(500),
  }),
  paymentList: Joi.object({
    q: text(100), supplierId: objectId, mode: Joi.string().valid(...SUPPLIER_PAYMENT_MODES), status: Joi.string().valid('done', 'cancelled'), from: day, to: day, page, limit,
  }),
};
