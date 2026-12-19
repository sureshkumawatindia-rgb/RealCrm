jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const Organization = require('../models/Organization');
const StockMove = require('../models/StockMove');
const { KINDS, KIND_IDS } = require('../constants/erpSamples');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// agreem360 ERP's sample companies (1G; D163; docs/ERP.md section 9): a company of made-up data for a
// kind of business, made by an owner or admin, filled through the API (stock, a purchase from order to
// payment, sales, production, an expense) — every one of the ten kinds — without touching the real
// company; opened again rather than made twice; deleted with everything in it.
jest.setTimeout(240000);

describe('ERP sample companies', () => {
  let owner;
  let organizationId;
  const get = (url, token) => api().get(`/api/v1${url}`).set(bearer(token));
  const post = (url, body, token) => api().post(`/api/v1${url}`).set(bearer(token)).send(body || {});

  beforeAll(async () => {
    owner = await login('sample-owner@example.com');
    organizationId = owner.data.organizationId;
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'], name: 'Mehta Traders' } });
    expect((await post('/suite/erp/on', {}, owner.token)).status).toBe(200);
  });

  it('makes a manufacturer\'s sample company, filled the way that business works, and moves the owner into it', async () => {
    const res = await post('/suite/erp/sample', { kind: 'manufacturing' }, owner.token);
    expect(res.status).toBe(201);
    const sample = res.body.data;
    expect(sample).toMatchObject({ organizationName: 'Rathore Steel Furniture (sample)', kind: 'manufacturing', made: { products: 7, suppliers: 2, customers: 2 } });
    const me = (await get('/auth/me', sample.token)).body.data;
    expect(me.organization).toMatchObject({ name: 'Rathore Steel Furniture (sample)', apps: ['erp'], sample: { kind: 'manufacturing', fromName: 'Mehta Traders' } });
    expect(me.memberships.map((m) => m.organizationName).sort()).toEqual(['Mehta Traders', 'Rathore Steel Furniture (sample)']);

    const stock = (await get('/erp/stock?limit=50', sample.token)).body.data;
    const almirahs = stock.items.find((p) => p.name === 'Steel almirah 4 ft');
    expect(almirahs.quantity).toBe(4); // 6 made, 2 sold
    const production = (await get('/erp/production', sample.token)).body.data;
    expect(production.items.map((o) => o.status).sort()).toEqual(['completed', 'planned']);
    expect((await get('/erp/purchase-bills', sample.token)).body.data.items).toHaveLength(1);
    const orders = (await get('/erp/purchase-orders', sample.token)).body.data.items;
    expect(orders.map((o) => o.status).sort()).toEqual(['received', 'sent']);
    const invoices = (await get('/erp/books/gstr1', sample.token)).body.data;
    expect(invoices.totals.invoices).toBe(2);

    // The real company has none of it.
    expect((await get('/erp/stock?limit=50', owner.token)).body.data.items.find((p) => p.name === 'Steel almirah 4 ft')).toBeUndefined();
    expect((await get('/erp/purchase-bills', owner.token)).body.data.items).toHaveLength(0);
    expect((await get('/auth/me', owner.token)).body.data.organization.sample).toBeNull();

    // Asked again for the same kind: opened, not made twice; another kind waits until it is deleted.
    const again = await post('/suite/erp/sample', { kind: 'manufacturing' }, owner.token);
    expect(again.body.data).toMatchObject({ existing: true, organizationId: sample.organizationId });
    expect((await post('/suite/erp/sample', { kind: 'pharma' }, owner.token)).body.code).toBe('SAMPLE_EXISTS');
    expect((await post('/suite/erp/sample', { kind: 'pharma' }, sample.token)).body.code).toBe('SAMPLE_IN_SAMPLE');

    // Deleted from inside it: back to the real company, and nothing of it is left.
    const back = await post('/suite/erp/sample/delete', {}, sample.token);
    expect(back.status).toBe(200);
    expect(String(back.body.data.organizationId)).toBe(String(organizationId));
    expect(await Organization.findById(sample.organizationId)).toBeNull();
    expect(await StockMove.countDocuments({ organizationId: sample.organizationId })).toBe(0);
    expect((await post('/suite/erp/sample/delete', {}, back.body.data.token)).body.code).toBe('NOT_SAMPLE');
  });

  it('fills every one of the ten kinds of business', async () => {
    for (const kind of KIND_IDS) {
      const res = await post('/suite/erp/sample', { kind }, owner.token);
      expect({ kind, status: res.status, message: res.body.message }).toEqual({ kind, status: 201, message: 'Sample company ready' });
      const sample = res.body.data;
      expect(sample.made.products).toBe(KINDS[kind].products.length);
      const stock = (await get('/erp/stock?limit=50', sample.token)).body.data;
      expect(stock.items.length).toBe(KINDS[kind].products.length);
      const made = (KINDS[kind].production || []).filter((run) => run.finish).length;
      const done = (await get('/erp/production?status=completed', sample.token)).body.data.items.length;
      expect({ kind, done }).toEqual({ kind, done: made });
      expect((await post('/suite/erp/sample/delete', {}, sample.token)).status).toBe(200);
    }
  });

  it('is for owners and admins of a company that may use ERP', async () => {
    const agent = await inviteAndJoin(owner.token, 'sample-agent@example.com');
    expect((await post('/suite/erp/sample', { kind: 'retail' }, agent.token)).status).toBe(403);
    expect((await post('/suite/erp/sample', { kind: 'bakery' }, owner.token)).status).toBe(400);
    const other = await login('sample-other@example.com');
    expect((await post('/suite/erp/sample', { kind: 'retail' }, other.token)).body.code).toBe('EARLY_ACCESS_ONLY');
  });
});
