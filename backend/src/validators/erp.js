const Joi = require('joi');
const { STOCK_MOVE_KINDS, ADJUST_REASONS } = require('../models/StockMove');

// agreem360 ERP (D156, D157; docs/ERP.md).
const objectId = Joi.string().hex().length(24);
const quantity = Joi.number().greater(0).max(1e9);
const day = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);
const unit = Joi.string().trim().max(20).allow('');
const batchNo = Joi.string().trim().max(40).allow('');
const serials = Joi.array().items(Joi.string().trim().min(1).max(60)).max(1000);
const paise = Joi.number().integer().min(0).max(1e12);
const entry = {
  note: Joi.string().trim().max(300).allow(''),
  at: Joi.date().iso().max('now'), // when it happened (today, or a day before)
};
const page = Joi.number().integer().min(1).max(1000).default(1);
const limit = Joi.number().integer().min(1).max(100).default(50);
const godownFields = {
  name: Joi.string().trim().min(1).max(80),
  code: Joi.string().trim().max(12).allow(''),
  address: Joi.string().trim().max(300).allow(''),
};

module.exports = {
  productParams: Joi.object({ productId: objectId.required() }),
  godownCreate: Joi.object({ ...godownFields, name: godownFields.name.required() }),
  godownUpdate: Joi.object({ ...godownFields, isDefault: Joi.boolean().valid(true), active: Joi.boolean().valid(true) }).min(1),
  settings: Joi.object({
    purchasePricePaise: paise.allow(null),
    reorderLevel: Joi.number().min(0).max(1e9).allow(null),
    reorderQty: Joi.number().min(0).max(1e9).allow(null),
    tracking: Joi.string().valid('none', 'batch', 'serial'),
    units: Joi.array().items(Joi.object({ name: Joi.string().trim().min(1).max(20).required(), factor: Joi.number().greater(0).max(1e6).required() })).max(5),
    barcode: Joi.string().trim().max(48).pattern(/^[\x20-\x7e]*$/).allow('').messages({ 'string.pattern.base': 'A barcode uses letters, digits and signs only.' }),
  }).min(1),
  opening: Joi.object({
    productId: objectId.required(), godownId: objectId, quantity: quantity.required(), unit, unitCostPaise: paise.allow(null), batchNo, expiry: Joi.date().iso().allow(null), serials, ...entry,
  }),
  adjust: Joi.object({
    direction: Joi.string().valid('in', 'out').required(), reason: Joi.string().valid(...ADJUST_REASONS).required(),
    productId: objectId.required(), godownId: objectId, quantity: quantity.required(), unit, unitCostPaise: paise.allow(null), batchNo, expiry: Joi.date().iso().allow(null), serials, ...entry,
  }),
  transfer: Joi.object({
    fromGodownId: objectId.required(), toGodownId: objectId.required(),
    lines: Joi.array().items(Joi.object({ productId: objectId.required(), quantity: quantity.required(), unit, batchNo, serials })).min(1).max(100).required(),
    ...entry,
  }),
  count: Joi.object({
    godownId: objectId,
    lines: Joi.array().items(Joi.object({ productId: objectId.required(), counted: Joi.number().min(0).max(1e9).required(), unit, batchNo, expiry: Joi.date().iso().allow(null) })).min(1).max(200).required(),
    ...entry,
  }),
  stockList: Joi.object({
    q: Joi.string().trim().max(100).allow(''), godownId: objectId, status: Joi.string().valid('tracked', 'all', 'in', 'low', 'out').default('tracked'), page, limit,
    ids: Joi.string().pattern(/^[a-f0-9]{24}(,[a-f0-9]{24}){0,99}$/i), // the labels page: these products
  }),
  moveList: Joi.object({ productId: objectId, godownId: objectId, kind: Joi.string().valid(...STOCK_MOVE_KINDS), from: day, to: day, page, limit }),
  expiry: Joi.object({ days: Joi.number().integer().min(1).max(730).default(90) }),
  lookup: Joi.object({ code: Joi.string().trim().min(1).max(60).required() }),
};
