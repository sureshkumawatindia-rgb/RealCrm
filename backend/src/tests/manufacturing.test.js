jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const User = require('../models/User');
const { financialYear } = require('../utils/money');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// agreem360 ERP → Manufacturing (Phase 1F of docs/SUITE_10_PHASES_PLAN.md; D162, docs/ERP.md section 8):
// bills of materials (their cost per unit, one default, never made from themselves), production
// orders (planned from a BOM, raw material issued in parts, finished with what was used, the scrap and
// the other costs — the cost per unit), the stock and the books after it, cancelling and undoing, a
// product made into a batch, and who may do what.
const FY = financialYear().slice(2);

describe('ERP manufacturing', () => {
  let owner;
  let organizationId;
  const get = (url, who = owner) => api().get(`/api/v1${url}`).set(bearer(who.token));
  const post = (url, body = {}, who = owner) => api().post(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const patch = (url, body, who = owner) => api().patch(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const stockOf = async (id) => (await get(`/erp/stock/${id}`)).body.data.product;
  const lineOf = (order, name) => order.materials.find((m) => m.name === name);
  let steel;
  let hinge;
  let lock;
  let almirah;
  let scrap;
  let bom;
  let first;

  beforeAll(async () => {
    owner = await login('make-owner@example.com');
    organizationId = owner.data.organizationId;
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'], gstin: '08AAACR5055K1Z7', name: 'Rathore Steel Furniture' } });
    expect((await post('/suite/erp/on')).status).toBe(200);
    steel = (await post('/products', { name: 'Steel sheet', unit: 'kg' })).body.data;
    hinge = (await post('/products', { name: 'Hinge', unit: 'pcs' })).body.data;
    lock = (await post('/products', { name: 'Lock', unit: 'pcs' })).body.data;
    almirah = (await post('/products', { name: 'Steel almirah', unit: 'pcs', pricePaise: 1200000, gstRatePct: 18 })).body.data;
    scrap = (await post('/products', { name: 'Steel scrap', unit: 'kg' })).body.data;
    await post('/erp/stock/opening', { productId: steel.id, quantity: 100, unitCostPaise: 8000 });
    await post('/erp/stock/opening', { productId: hinge.id, quantity: 50, unitCostPaise: 1500 });
    await post('/erp/stock/opening', { productId: lock.id, quantity: 10, unitCostPaise: 12000 });
    await patch(`/erp/stock/${scrap.id}`, { purchasePricePaise: 3000 });
  });

  it('keeps bills of materials: the cost per unit, one default, never made from itself', async () => {
    const res = await post('/erp/boms', {
      productId: almirah.id, name: 'Standard', outputQty: 1,
      items: [{ productId: steel.id, quantity: 20 }, { productId: hinge.id, quantity: 4 }, { productId: lock.id, quantity: 1 }],
      scrap: [{ productId: scrap.id, quantity: 1 }], otherCosts: [{ name: 'Labour', amountPaise: 30000 }],
    });
    expect(res.status).toBe(201);
    bom = res.body.data;
    expect(bom).toMatchObject({ isDefault: true, outputQty: 1, product: { name: 'Steel almirah' } });
    expect(bom.items.map((i) => [i.name, i.quantity, i.unitCostPaise, i.costPaise])).toEqual([['Steel sheet', 20, 8000, 160000], ['Hinge', 4, 1500, 6000], ['Lock', 1, 12000, 12000]]);
    expect(bom.cost).toMatchObject({ materialPaise: 178000, scrapPaise: 3000, otherPaise: 30000, totalPaise: 205000, unitCostPaise: 205000, noCost: [] });

    expect((await post('/erp/boms', { productId: almirah.id, items: [{ productId: almirah.id, quantity: 1 }] })).body.code).toBe('BOM_SELF');
    expect((await post('/erp/boms', { productId: almirah.id, items: [{ productId: hinge.id, quantity: 1 }, { productId: hinge.id, quantity: 2 }] })).body.code).toBe('BOM_ITEM_TWICE');
    expect((await post('/erp/boms', { productId: steel.id, items: [{ productId: almirah.id, quantity: 1 }] })).body.code).toBe('BOM_LOOP');

    // Another one made the default; archived, the first is the default again.
    const premium = (await post('/erp/boms', {
      productId: almirah.id, name: 'Premium', isDefault: true,
      items: [{ productId: steel.id, quantity: 24 }, { productId: hinge.id, quantity: 6 }, { productId: lock.id, quantity: 2 }],
    })).body.data;
    expect(premium.isDefault).toBe(true);
    expect((await get(`/erp/boms/${bom.id}`)).body.data.isDefault).toBe(false);
    expect((await patch(`/erp/boms/${premium.id}`, { active: false })).body.data).toMatchObject({ active: false, isDefault: false });
    expect((await get(`/erp/boms/${bom.id}`)).body.data.isDefault).toBe(true);
    expect((await get('/erp/boms?q=almirah')).body.data.items.map((b) => b.name)).toEqual(['Standard']);
    expect((await get('/erp/boms?active=false')).body.data.items.map((b) => b.name)).toEqual(['Premium']);
    expect((await get('/erp/production/products?q=almirah')).body.data[0]).toMatchObject({ name: 'Steel almirah', bomId: bom.id, boms: 1, quantity: null });
  });

  it('plans production from the BOM: the materials it needs, the scrap and costs, what it should cost', async () => {
    expect((await post('/erp/production', { productId: hinge.id, quantity: 5 })).body.code).toBe('NO_BOM');
    const res = await post('/erp/production', { productId: almirah.id, quantity: 5, notes: 'For Gupta Furniture' });
    expect(res.status).toBe(201);
    first = res.body.data;
    expect(first).toMatchObject({ number: `PRD/${FY}/0001`, status: 'planned', plannedQty: 5, bomName: 'Standard', materialGodownName: 'Main godown', outputGodownName: 'Main godown' });
    expect(first.materials.map((m) => [m.name, m.plannedQty, m.inStock])).toEqual([['Steel sheet', 100, 100], ['Hinge', 20, 50], ['Lock', 5, 10]]);
    expect(first.scrap).toEqual([expect.objectContaining({ name: 'Steel scrap', plannedQty: 5, quantity: 0 })]);
    expect(first.otherCosts).toEqual([{ name: 'Labour', amountPaise: 150000 }]);
    expect(first.estimate).toMatchObject({ materialPaise: 890000, scrapPaise: 15000, otherPaise: 150000, unitCostPaise: 205000 });
  });

  it('issues raw material in parts, never more than the godown has', async () => {
    const steelLine = lineOf(first, 'Steel sheet');
    let order = (await post(`/erp/production/${first.id}/issue`, { items: [{ lineId: steelLine.id, quantity: 60 }] })).body.data;
    expect(order.status).toBe('in_progress');
    expect(lineOf(order, 'Steel sheet')).toMatchObject({ issuedQty: 60, toIssueQty: 40, inStock: 40 });
    order = (await post(`/erp/production/${first.id}/issue`, {})).body.data; // the rest
    expect(order.materials.map((m) => [m.name, m.issuedQty, m.inStock])).toEqual([['Steel sheet', 100, 0], ['Hinge', 20, 30], ['Lock', 5, 5]]);
    expect(order.issuedValuePaise).toBe(890000);
    const more = await post(`/erp/production/${first.id}/issue`, { items: [{ lineId: steelLine.id, quantity: 1 }] });
    expect(more.status).toBe(409);
    expect(more.body.code).toBe('NOT_ENOUGH_STOCK');
    expect((await post(`/erp/production/${first.id}/issue`, {})).body.code).toBe('NOTHING_TO_ISSUE');
  });

  it('finishes: what was made comes in at its cost — materials used, less the scrap, plus the other costs', async () => {
    const res = await post(`/erp/production/${first.id}/finish`, {
      madeQty: 5, materials: [{ lineId: lineOf(first, 'Steel sheet').id, usedQty: 98 }], scrap: [{ productId: scrap.id, quantity: 4 }],
    });
    expect(res.status).toBe(200);
    const done = res.body.data;
    expect(done).toMatchObject({ status: 'completed', madeQty: 5 });
    expect(done.cost).toEqual({ materialPaise: 874000, scrapPaise: 12000, otherPaise: 150000, totalPaise: 1012000, unitCostPaise: 202400 });
    expect(lineOf(done, 'Steel sheet')).toMatchObject({ issuedQty: 100, returnedQty: 2, usedQty: 98, valuePaise: 784000 });
    expect(done.moves.map((m) => m.kind).sort()).toEqual(['consumption', 'consumption', 'consumption', 'consumption', 'consumption_return', 'production_in', 'production_in']);
    expect(await stockOf(almirah.id)).toMatchObject({ quantity: 5, valuePaise: 1012000, avgCostPaise: 202400 });
    expect(await stockOf(steel.id)).toMatchObject({ quantity: 2, valuePaise: 16000 });
    expect(await stockOf(scrap.id)).toMatchObject({ quantity: 4, valuePaise: 12000 });
    expect((await post(`/erp/production/${first.id}/finish`, { madeQty: 1 })).body.code).toBe('PRODUCTION_CLOSED');
    expect((await get('/erp/production')).body.data.summary).toMatchObject({ planned: 0, inProgress: 0, finishedThisMonth: 1, madeThisMonthPaise: 1012000 });
    // The books: the stock's value grew only by the other costs (labour), which sit in the closing stock.
    const pl = (await get('/erp/books/profit-loss')).body.data;
    expect(pl).toMatchObject({ broughtInPaise: 995000, closingStockPaise: 1145000, grossProfitPaise: 150000 });
  });

  it('finishes in one go, cancels with the materials back, undoes a finished order while its goods are there', async () => {
    await post('/erp/stock/adjust', { direction: 'in', reason: 'found', productId: steel.id, quantity: 50, unitCostPaise: 8000 });
    // In progress, cancelled: the hinges come back.
    const fourHinges = (await post('/erp/production', { productId: almirah.id, quantity: 1 })).body.data;
    await post(`/erp/production/${fourHinges.id}/issue`, { items: [{ lineId: lineOf(fourHinges, 'Hinge').id, quantity: 4 }] });
    expect((await stockOf(hinge.id)).quantity).toBe(26);
    const cancelled = (await post(`/erp/production/${fourHinges.id}/cancel`, { reason: 'Planned twice' })).body.data;
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Planned twice' });
    expect(cancelled.moves.map((m) => m.kind)).toEqual(['consumption', 'consumption_return']);
    expect((await stockOf(hinge.id)).quantity).toBe(30);

    // Finished at once: the planned materials go out as it is finished.
    const second = (await post('/erp/production', { productId: almirah.id, quantity: 2 })).body.data;
    expect(second.number).toBe(`PRD/${FY}/0003`);
    const done = (await post(`/erp/production/${second.id}/finish`, { madeQty: 2 })).body.data;
    expect(done.cost).toEqual({ materialPaise: 356000, scrapPaise: 6000, otherPaise: 60000, totalPaise: 410000, unitCostPaise: 205000 });
    expect(await stockOf(almirah.id)).toMatchObject({ quantity: 7, valuePaise: 1422000 });
    expect((await stockOf(steel.id)).quantity).toBe(12);

    // Undone: the almirahs and scrap out again, the materials back.
    const undone = (await post(`/erp/production/${second.id}/cancel`, {})).body.data;
    expect(undone.status).toBe('cancelled');
    expect(await stockOf(almirah.id)).toMatchObject({ quantity: 5, valuePaise: 1012000 });
    expect(await stockOf(steel.id)).toMatchObject({ quantity: 52, valuePaise: 416000 });
    expect(await stockOf(scrap.id)).toMatchObject({ quantity: 4, valuePaise: 12000 });
    expect((await stockOf(hinge.id)).quantity).toBe(30);
    expect((await post(`/erp/production/${second.id}/cancel`, {})).body.code).toBe('PRODUCTION_CLOSED');

    // What was made has left the godown: it cannot be undone.
    await post('/erp/stock/adjust', { direction: 'out', reason: 'damage', productId: almirah.id, quantity: 5 });
    const gone = await post(`/erp/production/${first.id}/cancel`, {});
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('MADE_GOODS_GONE');
  });

  it('makes a product that keeps batches into a batch with its expiry', async () => {
    const polish = (await post('/products', { name: 'Wood polish', unit: 'ltr' })).body.data;
    const lacquer = (await post('/products', { name: 'Lacquer', unit: 'ltr' })).body.data;
    await patch(`/erp/stock/${polish.id}`, { tracking: 'batch' });
    await post('/erp/stock/opening', { productId: lacquer.id, quantity: 10, unitCostPaise: 20000 });
    await post('/erp/boms', { productId: polish.id, outputQty: 10, items: [{ productId: lacquer.id, quantity: 8 }] });
    const order = (await post('/erp/production', { productId: polish.id, quantity: 10 })).body.data;
    expect((await post(`/erp/production/${order.id}/finish`, { madeQty: 10 })).body.code).toBe('BATCH_REQUIRED');
    const done = (await post(`/erp/production/${order.id}/finish`, { madeQty: 10, batchNo: 'WP-01', expiry: '2027-06-30' })).body.data;
    expect(done).toMatchObject({ status: 'completed', batchNo: 'WP-01', cost: { totalPaise: 160000, unitCostPaise: 16000 } });
    const item = (await get(`/erp/stock/${polish.id}`)).body.data;
    expect(item.product).toMatchObject({ quantity: 10, valuePaise: 160000 });
    expect(item.balances).toEqual([expect.objectContaining({ batchNo: 'WP-01', quantity: 10 })]);
  });

  it('needs the Manufacturing module; cancelling needs the right to delete; another company sees none', async () => {
    const agent = await inviteAndJoin(owner.token, 'make-agent@example.com');
    expect((await get('/erp/boms', agent)).status).toBe(403);
    const user = await User.findOne({ email: 'make-agent@example.com' });
    await OrganizationMember.updateOne({ userId: user._id, organizationId }, { $set: { modules: ['manufacturing'] } });
    expect((await get('/erp/production', agent)).status).toBe(200);
    const planned = await post('/erp/production', { productId: almirah.id, quantity: 1 }, agent);
    expect(planned.status).toBe(201);
    expect((await post(`/erp/production/${planned.body.data.id}/cancel`, {}, agent)).status).toBe(403);

    const other = await login('make-other@example.com');
    await Organization.updateOne({ _id: other.data.organizationId }, { $set: { 'suite.early': ['erp'] } });
    await post('/suite/erp/on', {}, other);
    expect((await get('/erp/boms', other)).body.data.items).toEqual([]);
    expect((await get(`/erp/boms/${bom.id}`, other)).status).toBe(404);
    expect((await get(`/erp/production/${first.id}`, other)).status).toBe(404);
    expect((await post('/erp/production', { productId: almirah.id, quantity: 1 }, other)).status).toBe(404);
  });
});
