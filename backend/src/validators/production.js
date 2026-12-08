const Joi = require('joi');
const { PRODUCTION_STATUSES } = require('../models/ProductionOrder');

// agreem360 ERP → Manufacturing (D162; docs/ERP.md section 8): bills of materials and production orders.
const objectId = Joi.string().hex().length(24);
const day = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).messages({ 'string.pattern.base': 'Choose a date.' });
const paise = Joi.number().integer().min(0).max(1e12);
const text = (max) => Joi.string().trim().max(max).allow('');
const page = Joi.number().integer().min(1).max(1000).default(1);
const limit = Joi.number().integer().min(1).max(100).default(50);
const quantity = Joi.number().greater(0).max(1e9);
const quantityOrZero = Joi.number().min(0).max(1e9);
const serials = Joi.array().items(Joi.string().trim().min(1).max(60)).max(1000);
const ids = Joi.string().pattern(/^[a-f0-9]{24}(,[a-f0-9]{24}){0,99}$/i);

const otherCosts = Joi.array().items(Joi.object({ name: Joi.string().trim().min(1).max(60).required(), amountPaise: paise.required() })).max(10);
const bomItems = Joi.array().items(Joi.object({ productId: objectId.required(), quantity: quantity.required(), note: text(120) })).min(1).max(100);
const bomScrap = Joi.array().items(Joi.object({ productId: objectId.required(), quantity: quantity.required() })).max(20);
const reason = Joi.object({ reason: text(300) });

module.exports = {
  products: Joi.object({ q: text(100), ids, limit: Joi.number().integer().min(1).max(20).default(10) }),

  bomList: Joi.object({ q: text(100), productId: objectId, active: Joi.boolean().default(true), page, limit }),
  bomCreate: Joi.object({
    productId: objectId.required(), name: text(60), outputQty: quantity.default(1), items: bomItems.required(), scrap: bomScrap, otherCosts,
    isDefault: Joi.boolean(), notes: text(1000),
  }),
  bomUpdate: Joi.object({
    name: text(60), outputQty: quantity, items: bomItems, scrap: bomScrap, otherCosts, isDefault: Joi.boolean(), active: Joi.boolean(), notes: text(1000),
  }).min(1),

  orderList: Joi.object({ q: text(100), status: Joi.string().valid(...PRODUCTION_STATUSES, 'open'), productId: objectId, from: day, to: day, page, limit }),
  orderCreate: Joi.object({
    productId: objectId.required(), bomId: objectId, quantity: quantity.required(), materialGodownId: objectId, outputGodownId: objectId,
    plannedOn: day, notes: text(1000),
  }),
  issue: Joi.object({
    items: Joi.array().items(Joi.object({
      lineId: objectId, productId: objectId, quantity: quantity.required(), batchNo: text(40), serials,
    }).xor('lineId', 'productId')).max(100),
    date: day, note: text(300),
  }),
  finish: Joi.object({
    madeQty: quantity.required(),
    rejectedQty: quantityOrZero,
    materials: Joi.array().items(Joi.object({ lineId: objectId.required(), usedQty: quantityOrZero.required() })).max(100),
    scrap: Joi.array().items(Joi.object({ productId: objectId.required(), quantity: quantityOrZero.required(), unitValuePaise: paise })).max(20),
    otherCosts,
    batchNo: text(40), expiry: day, serials,
    date: day, note: text(300),
  }),
  reason,
};
