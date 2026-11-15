jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const Order = require('../models/Order');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const Product = require('../models/Product');
const StockBalance = require('../models/StockBalance');
const StockMove = require('../models/StockMove');
const User = require('../models/User');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// agreem360 ERP's stock (Phase 1B of docs/SUITE_10_PHASES_PLAN.md; D157, docs/ERP.md): the stock
// ledger, godowns, the weighted average cost, other units, batches (first to expire goes first),
// serial numbers, transfers, counts and undo, orders and Products through the ledger, the low-stock
// bell, reports, barcodes, and who may do what.
const DAY = 24 * 60 * 60 * 1000;

describe('ERP stock', () => {
  let owner;
  let organizationId;
  const get = (url, who = owner) => api().get(`/api/v1${url}`).set(bearer(who.token));
  const post = (url, body = {}, who = owner) => api().post(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const patch = (url, body, who = owner) => api().patch(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const stockOf = async (id) => (await get(`/erp/stock/${id}`)).body.data.product;
  const newProduct = async (fields) => (await post('/products', { pricePaise: 50000, unit: 'pcs', ...fields })).body.data;
  let main;
  let yarn;

  beforeAll(async () => {
    owner = await login('stock-owner@example.com');
    organizationId = owner.data.organizationId;
    // Before ERP: the CRM's own quantity.
    yarn = await newProduct({ name: 'Cotton yarn', unit: 'kg', stockQty: 40 });
    await Product.updateOne({ _id: yarn.id }, { $set: { purchasePricePaise: 20000 } });
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'] } });
    expect((await post('/suite/erp/on')).status).toBe(200);
    main = (await get('/erp/godowns')).body.data[0];
  });

  it('turning ERP on puts every quantity in the ledger, in the Main godown, at the usual buying rate', async () => {
    expect(main).toMatchObject({ name: 'Main godown', isDefault: true, active: true, products: 1 });
    const item = await stockOf(yarn.id);
    expect(item).toMatchObject({ quantity: 40, valuePaise: 800000, avgCostPaise: 20000, status: 'ok' });
    const moves = (await get(`/erp/stock/moves?productId=${yarn.id}`)).body.data.items;
    expect(moves.map((m) => [m.kind, m.quantity])).toEqual([['opening', 40]]);
  });

  it('stock in at a cost moves the average; stock out leaves at the average, never below zero', async () => {
    expect((await post('/erp/stock/adjust', { direction: 'in', reason: 'found', productId: yarn.id, quantity: 60, unitCostPaise: 25000 })).status).toBe(201);
    expect(await stockOf(yarn.id)).toMatchObject({ quantity: 100, valuePaise: 2300000, avgCostPaise: 23000 });
    expect((await post('/erp/stock/adjust', { direction: 'out', reason: 'damage', productId: yarn.id, quantity: 30 })).status).toBe(201);
    expect(await stockOf(yarn.id)).toMatchObject({ quantity: 70, valuePaise: 1610000, avgCostPaise: 23000 });
    const refused = await post('/erp/stock/adjust', { direction: 'out', reason: 'damage', productId: yarn.id, quantity: 71 });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('NOT_ENOUGH_STOCK');
    expect(Number(refused.body.errors[0].message)).toBe(70);
  });

  it('counts in other units: 2 boxes of 12 are 24 pieces', async () => {
    const bulbs = await newProduct({ name: 'LED bulb 9W' });
    expect((await patch(`/erp/stock/${bulbs.id}`, { units: [{ name: 'box', factor: 12 }], purchasePricePaise: 6000 })).status).toBe(200);
    expect((await patch(`/erp/stock/${bulbs.id}`, { units: [{ name: 'pcs', factor: 1 }] })).body.code).toBe('UNITS_INVALID');
    const res = await post('/erp/stock/opening', { productId: bulbs.id, quantity: 2, unit: 'box' });
    expect(res.status).toBe(201);
    expect(res.body.data.moves[0]).toMatchObject({ quantity: 24, entered: { quantity: 2, unit: 'box' }, unitCostPaise: 6000 });
    expect(await stockOf(bulbs.id)).toMatchObject({ quantity: 24, valuePaise: 144000 });
  });

  it('batches: stock goes out first-to-expire first, and the expiry report lists what expires soon', async () => {
    const syrup = await newProduct({ name: 'Cough syrup 100ml' });
    await patch(`/erp/stock/${syrup.id}`, { tracking: 'batch' });
    expect((await post('/erp/stock/opening', { productId: syrup.id, quantity: 5 })).body.code).toBe('BATCH_REQUIRED');
    await post('/erp/stock/opening', { productId: syrup.id, quantity: 10, batchNo: 'B-LATE', expiry: new Date(Date.now() + 200 * DAY).toISOString(), unitCostPaise: 4000 });
    await post('/erp/stock/opening', { productId: syrup.id, quantity: 10, batchNo: 'B-SOON', expiry: new Date(Date.now() + 20 * DAY).toISOString(), unitCostPaise: 4000 });
    const out = await post('/erp/stock/adjust', { direction: 'out', reason: 'sample', productId: syrup.id, quantity: 12 });
    expect(out.body.data.moves.map((m) => [m.batchNo, m.quantity])).toEqual([['B-SOON', -10], ['B-LATE', -2]]);
    const item = (await get(`/erp/stock/${syrup.id}`)).body.data;
    expect(item.balances.map((b) => [b.batchNo, b.quantity])).toEqual([['B-LATE', 8]]);
    await post('/erp/stock/opening', { productId: syrup.id, quantity: 5, batchNo: 'B-NEXT', expiry: new Date(Date.now() + 10 * DAY).toISOString() });
    const expiring = (await get('/erp/stock/reports/expiry?days=90')).body.data;
    expect(expiring.map((b) => [b.batchNo, b.quantity])).toEqual([['B-NEXT', 5]]);
    expect(expiring[0].daysLeft).toBeGreaterThanOrEqual(9);
    expect((await patch(`/erp/stock/${syrup.id}`, { tracking: 'none' })).body.code).toBe('TRACKING_WITH_STOCK');
  });

  it('serial numbers: one per piece, a piece never in stock twice, the oldest go out first', async () => {
    const fan = await newProduct({ name: 'Ceiling fan 1200mm' });
    await patch(`/erp/stock/${fan.id}`, { tracking: 'serial' });
    expect((await post('/erp/stock/opening', { productId: fan.id, quantity: 2, serials: ['F-1'] })).body.code).toBe('SERIALS_REQUIRED');
    expect((await post('/erp/stock/opening', { productId: fan.id, quantity: 1.5, serials: ['F-1'] })).body.code).toBe('WHOLE_PIECES');
    expect((await post('/erp/stock/opening', { productId: fan.id, quantity: 3, serials: ['F-1', 'F-2', 'F-3'], unitCostPaise: 150000 })).status).toBe(201);
    expect((await post('/erp/stock/opening', { productId: fan.id, quantity: 1, serials: ['F-2'] })).body.code).toBe('SERIAL_IN_STOCK');
    const out = await post('/erp/stock/adjust', { direction: 'out', reason: 'own_use', productId: fan.id, quantity: 2 });
    expect(out.body.data.moves[0].serials).toEqual(['F-1', 'F-2']);
    const item = (await get(`/erp/stock/${fan.id}`)).body.data;
    expect(item.serials).toEqual({ count: 1, items: [{ serial: 'F-3', godown: 'Main godown' }] });
    expect((await post('/erp/stock/count', { lines: [{ productId: fan.id, counted: 1 }] })).body.code).toBe('COUNT_SERIALS');
  });

  it('moves stock between godowns at no change of value; an empty godown can be archived, the default cannot', async () => {
    const shop = (await post('/erp/godowns', { name: 'Shop', code: 'shp' })).body.data;
    expect(shop).toMatchObject({ name: 'Shop', code: 'SHP', isDefault: false });
    expect((await post('/erp/godowns', { name: 'shop' })).body.code).toBe('GODOWN_EXISTS');
    const before = await stockOf(yarn.id);
    expect((await post('/erp/stock/transfer', { fromGodownId: main.id, toGodownId: shop.id, lines: [{ productId: yarn.id, quantity: 20 }] })).status).toBe(201);
    expect(await stockOf(yarn.id)).toMatchObject({ quantity: before.quantity, valuePaise: before.valuePaise });
    const atShop = (await get(`/erp/stock?godownId=${shop.id}`)).body.data.items;
    expect(atShop.map((p) => [p.name, p.godownQuantity])).toEqual([['Cotton yarn', 20]]);
    expect((await post(`/erp/godowns/${shop.id}/archive`)).body.code).toBe('GODOWN_NOT_EMPTY');
    expect((await post(`/erp/godowns/${main.id}/archive`)).body.code).toBe('DEFAULT_GODOWN');
    expect((await post('/erp/stock/transfer', { fromGodownId: shop.id, toGodownId: shop.id, lines: [{ productId: yarn.id, quantity: 1 }] })).body.code).toBe('SAME_GODOWN');
    await post('/erp/stock/transfer', { fromGodownId: shop.id, toGodownId: main.id, lines: [{ productId: yarn.id, quantity: 20 }] });
    expect((await post(`/erp/godowns/${shop.id}/archive`)).body.data).toMatchObject({ active: false });
  });

  it('a stock count makes the differences, and undo takes the whole entry back once', async () => {
    const res = await post('/erp/stock/count', { godownId: main.id, lines: [{ productId: yarn.id, counted: 65 }] });
    expect(res.body.data).toMatchObject({ counted: 1, changed: 1 });
    expect(res.body.data.moves[0]).toMatchObject({ kind: 'adjust_out', quantity: -5, reason: 'count' });
    expect((await stockOf(yarn.id)).quantity).toBe(65);
    expect((await post(`/erp/stock/moves/${res.body.data.moves[0].id}/undo`)).status).toBe(200);
    expect(await stockOf(yarn.id)).toMatchObject({ quantity: 70, avgCostPaise: 23000 });
    expect((await post(`/erp/stock/moves/${res.body.data.moves[0].id}/undo`)).body.code).toBe('ALREADY_UNDONE');
  });

  it('a dispatched order takes its stock through the ledger, and cancelling it brings the stock back', async () => {
    const line = { productId: yarn.id, name: 'Cotton yarn', quantity: 10, unitPricePaise: 50000, subtotalPaise: 500000, taxPaise: 0, totalPaise: 500000 };
    const order = await Order.create({ organizationId, number: 'SO/26-27/0901', financialYear: '2026-27', stage: 'Received', items: [line], totals: { grandTotalPaise: 500000 } });
    expect((await post(`/orders/${order._id}/stage`, { stage: 'Dispatched' })).status).toBe(200);
    expect((await stockOf(yarn.id)).quantity).toBe(60);
    const sale = await StockMove.findOne({ 'ref.id': order._id, kind: 'sale' }).lean();
    expect(sale).toMatchObject({ quantity: -10, unitCostPaise: 23000, ref: { kind: 'order', number: 'SO/26-27/0901' } });
    expect((await Order.findById(order._id).lean()).stockMoves).toEqual([{ productId: new mongoose.Types.ObjectId(yarn.id), quantity: 10, ledger: true }]);
    expect((await post(`/orders/${order._id}/stage`, { stage: 'Cancelled', cancelReason: 'Customer changed the order' })).status).toBe(200);
    expect(await stockOf(yarn.id)).toMatchObject({ quantity: 70, avgCostPaise: 23000 });
    expect(await StockMove.countDocuments({ 'ref.id': order._id, kind: 'sale_return' })).toBe(1);
  });

  it('with ERP on, a quantity typed on Products is a count in the default godown', async () => {
    expect((await patch(`/products/${yarn.id}`, { stockQty: 75 })).body.data.stockQty).toBe(75);
    const last = (await get(`/erp/stock/moves?productId=${yarn.id}&limit=1`)).body.data.items[0];
    expect(last).toMatchObject({ kind: 'adjust_in', quantity: 5, reason: 'count', note: 'Changed on Products' });
    const fresh = await newProduct({ name: 'Packing tape', stockQty: 12 });
    expect(fresh.stockQty).toBe(12);
    expect(await StockMove.countDocuments({ productId: fresh.id, kind: 'opening' })).toBe(1);
    const syrup = await Product.findOne({ name: 'Cough syrup 100ml' }).lean();
    expect((await patch(`/products/${syrup._id}`, { stockQty: 1 })).body.code).toBe('USE_ERP_STOCK');
  });

  it('gives stock that had no cost its value once the buying rate is given', async () => {
    const tape = await Product.findOne({ name: 'Packing tape' }).lean();
    expect(await stockOf(tape._id)).toMatchObject({ quantity: 12, valuePaise: 0 });
    await patch(`/erp/stock/${tape._id}`, { purchasePricePaise: 3500 });
    expect(await stockOf(tape._id)).toMatchObject({ valuePaise: 42000, avgCostPaise: 3500 });
    expect(await StockMove.countDocuments({ productId: tape._id, kind: 'revalue', quantity: 0, valuePaise: 42000 })).toBe(1);
    await patch(`/erp/stock/${tape._id}`, { purchasePricePaise: 4000 }); // valued already: the new rate is for stock to come
    expect((await stockOf(tape._id)).valuePaise).toBe(42000);
  });

  it('rings the low-stock bell once, and again only after the stock was back above the level', async () => {
    const bells = () => Notification.countDocuments({ organizationId, title: 'Low stock: Cotton yarn' });
    await patch(`/erp/stock/${yarn.id}`, { reorderLevel: 80, reorderQty: 50 });
    expect(await bells()).toBe(1);
    expect((await stockOf(yarn.id)).status).toBe('low');
    await post('/erp/stock/adjust', { direction: 'out', reason: 'sample', productId: yarn.id, quantity: 1 });
    expect(await bells()).toBe(1);
    await post('/erp/stock/adjust', { direction: 'in', reason: 'found', productId: yarn.id, quantity: 26 });
    expect((await Product.findById(yarn.id).lean()).lowStockAlertAt).toBeUndefined();
    await post('/erp/stock/adjust', { direction: 'out', reason: 'sample', productId: yarn.id, quantity: 25 });
    expect(await bells()).toBe(2);
    const low = (await get('/erp/stock/reports/low')).body.data;
    expect(low.find((p) => p.name === 'Cotton yarn')).toMatchObject({ quantity: 75, reorderLevel: 80, suggestedQty: 50 });
  });

  it('reports the value by godown, the age of the stock, and the ledger as a spreadsheet', async () => {
    const valuation = (await get('/erp/stock/reports/valuation')).body.data;
    const total = (await get('/erp/stock')).body.data.totals.valuePaise;
    expect(Math.abs(valuation.totalPaise - total)).toBeLessThanOrEqual(2);
    expect(valuation.byGodown[0]).toMatchObject({ name: 'Main godown' });
    const ageing = (await get('/erp/stock/reports/ageing')).body.data;
    expect(ageing.buckets.map((b) => b.name)).toEqual(['0-30', '31-60', '61-90', '91-180', '180+']);
    expect(ageing.items.find((p) => p.name === 'Cotton yarn').buckets['0-30']).toBe(75);
    const csv = await get(`/erp/stock/moves.csv?productId=${yarn.id}`);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.startsWith('﻿Date,Product,SKU,Godown,Kind,Quantity')).toBe(true);
    expect(csv.text).toMatch(/Cotton yarn,,Main godown,opening,40,kg/);
  });

  it('finds a product by its barcode or SKU; a barcode belongs to one product', async () => {
    await patch(`/erp/stock/${yarn.id}`, { barcode: '8901234567890' });
    expect((await get('/erp/stock/lookup?code=8901234567890')).body.data).toMatchObject({ name: 'Cotton yarn', unit: 'kg' });
    const tape = await Product.findOne({ name: 'Packing tape' });
    tape.sku = 'TAPE-48';
    await tape.save();
    expect((await get('/erp/stock/lookup?code=tape-48')).body.data.name).toBe('Packing tape');
    expect((await patch(`/erp/stock/${tape._id}`, { barcode: '8901234567890' })).body.code).toBe('BARCODE_TAKEN');
    expect((await get('/erp/stock/lookup?code=NOPE')).status).toBe(404);
  });

  it('needs the Stock module; undo needs the right to delete; another company sees none of it', async () => {
    const agent = await inviteAndJoin(owner.token, 'stock-agent@example.com');
    expect((await get('/erp/stock', agent)).status).toBe(403);
    const user = await User.findOne({ email: 'stock-agent@example.com' });
    await OrganizationMember.updateOne({ userId: user._id, organizationId }, { $set: { modules: ['inventory'] } });
    expect((await get('/erp/stock', agent)).status).toBe(200);
    const entry = await post('/erp/stock/adjust', { direction: 'in', reason: 'found', productId: yarn.id, quantity: 1 }, agent);
    expect(entry.status).toBe(201);
    expect((await post(`/erp/stock/moves/${entry.body.data.moves[0].id}/undo`, {}, agent)).status).toBe(403);
    expect((await get('/erp/summary', agent)).status).toBe(403); // the home's numbers need the ERP module

    const other = await login('stock-other@example.com');
    await Organization.updateOne({ _id: other.data.organizationId }, { $set: { 'suite.early': ['erp'] } });
    await post('/suite/erp/on', {}, other);
    expect((await get('/erp/stock', other)).body.data.items).toEqual([]);
    expect((await get(`/erp/stock/${yarn.id}`, other)).status).toBe(404);
    expect((await post('/erp/stock/adjust', { direction: 'in', reason: 'found', productId: yarn.id, quantity: 1 }, other)).status).toBe(404);
  });

  it('catches up with stock changed while ERP was off', async () => {
    await post('/suite/erp/off');
    expect((await patch(`/products/${yarn.id}`, { stockQty: 50 })).body.data.stockQty).toBe(50); // the CRM's own quantity
    await post('/suite/erp/on');
    expect((await stockOf(yarn.id)).quantity).toBe(50);
    const ledger = await StockBalance.aggregate([{ $match: { productId: new mongoose.Types.ObjectId(yarn.id) } }, { $group: { _id: null, q: { $sum: '$quantity' } } }]);
    expect(ledger[0].q).toBe(50);
    expect(await StockMove.countDocuments({ productId: yarn.id, kind: 'reconcile' })).toBe(1);
  });
});
