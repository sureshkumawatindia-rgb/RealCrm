jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const env = require('../config/env');
const AuditLog = require('../models/AuditLog');
const Order = require('../models/Order');
const OrganizationMember = require('../models/OrganizationMember');
const Product = require('../models/Product');
const TaxInvoice = require('../models/TaxInvoice');
const User = require('../models/User');
const totp = require('../utils/totp');
const { PRODUCTS, APP_IDS, SUITE_MODULES, FREE_DAYS } = require('../constants/suiteProducts');
const { MODULES, HIDEABLE_MODULES } = require('../constants/permissions');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// The agreem360 suite (D155, D156; docs/SUITE_10_PHASES_PLAN.md, docs/ERP.md): one list of the
// products for every screen, the apps a company turns on (an early-access product only when the
// platform admin gave it), and the ERP's home numbers.
const FRONTEND = path.resolve(__dirname, '..', '..', '..', 'crm', 'frontend');
const en = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'i18n', 'en.json'), 'utf8'));
const DAY = 24 * 60 * 60 * 1000;

describe('The product list', () => {
  it('has the CRM and the ten products of the website, in the plan\'s order, each with its status', () => {
    const websiteIds = [...new Set(Object.keys(en).filter((k) => /^lp\.prod\.[a-z]+\.full$/.test(k)).map((k) => k.split('.')[2]))];
    expect(PRODUCTS.map((p) => p.id).sort()).toEqual(websiteIds.sort());
    expect(PRODUCTS.map((p) => p.id)).toEqual(['crm', 'erp', 'marketing', 'hrm', 'scm', 'pm', 'bi', 'cms', 'lms', 'itsm', 'bpm']);
    for (const product of PRODUCTS) {
      expect(['coming', 'beta', 'live']).toContain(product.status);
      expect(product.short).toBeTruthy();
      expect(product.icon).toMatch(/^fa-[a-z-]+$/);
      if (product.status !== 'coming') expect(fs.existsSync(path.join(FRONTEND, product.home))).toBe(true);
    }
    expect(APP_IDS).not.toContain('crm');
    expect(PRODUCTS.find((p) => p.id === 'erp')).toMatchObject({ status: 'beta', home: 'erp.html', modules: ['erp', 'inventory', 'purchase', 'sales', 'books', 'manufacturing'] });
  });

  it('gives each product\'s modules to the permissions, never to the pages a company may hide', () => {
    for (const module of SUITE_MODULES) {
      expect(MODULES).toContain(module);
      expect(HIDEABLE_MODULES).not.toContain(module);
    }
  });

  it('tells the website, without a sign-in, each product\'s status and nothing else', async () => {
    const res = await api().get('/api/v1/site/products');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body.data).toHaveLength(11);
    expect(res.body.data.find((p) => p.id === 'erp')).toEqual({ id: 'erp', short: 'ERP', status: 'beta' });
    expect(Object.keys(res.body.data[0]).sort()).toEqual(['id', 'short', 'status']);
  });
});

describe('A company\'s apps', () => {
  const ADMIN = 'suite-admin@example.com';
  const saved = env.platformAdminEmails;
  let owner;
  let agent;
  let admin;
  let secret;
  const codeAt = () => totp.codeAt(totp.base32Decode(secret), Date.now());
  const get = (who, url) => api().get(`/api/v1${url}`).set(bearer(who.token));
  const post = (who, url, body = {}) => api().post(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const app = async (who, id) => (await get(who, '/suite')).body.data.find((p) => p.id === id);
  const early = (on) => post(admin, `/platform/companies/${owner.data.organizationId}/actions`, { action: 'early', product: 'erp', on });

  beforeAll(async () => {
    env.platformAdminEmails = [ADMIN];
    owner = await login('suite-owner@example.com');
    agent = await inviteAndJoin(owner.token, 'suite-agent@example.com');
    admin = await login(ADMIN);
    secret = (await post(admin, '/auth/totp/setup')).body.data.secret;
    await post(admin, '/auth/totp/enable', { code: codeAt() });
    await User.updateOne({ email: ADMIN }, { $unset: { 'totp.lastStep': 1 } });
    expect((await post(admin, '/platform/unlock', { code: codeAt() })).status).toBe(200);
  });
  afterAll(() => { env.platformAdminEmails = saved; });

  it('starts with only the CRM: a product in early access waits for the platform, one coming soon cannot be turned on', async () => {
    const list = (await get(owner, '/suite')).body.data;
    expect(list.find((p) => p.id === 'crm')).toMatchObject({ on: true, always: true, available: false });
    expect(list.find((p) => p.id === 'erp')).toMatchObject({ status: 'beta', on: false, available: false, earlyAccess: false });
    expect(list.find((p) => p.id === 'marketing')).toMatchObject({ status: 'coming', on: false, available: false });
    expect((await get(owner, '/auth/me')).body.data.organization.apps).toEqual([]);

    expect((await post(owner, '/suite/erp/on')).body.code).toBe('EARLY_ACCESS_ONLY');
    expect((await post(owner, '/suite/marketing/on')).status).toBe(409);
    expect((await post(owner, '/suite/crm/on')).status).toBe(400);
    expect((await post(agent, '/suite/erp/on')).status).toBe(403);
    expect((await get(owner, '/erp/summary')).body.code).toBe('APP_OFF');
  });

  it('turns ERP on once the platform gives early access, free for 3 months, and off again keeping its free days', async () => {
    const row = (await early(true)).body.data;
    expect(row).toMatchObject({ early: ['erp'], apps: [] });
    expect(await app(owner, 'erp')).toMatchObject({ available: true, earlyAccess: true, on: false });

    const on = (await post(owner, '/suite/erp/on')).body.data;
    expect(on).toMatchObject({ on: true, available: false, freeDaysLeft: FREE_DAYS });
    const freeUntil = new Date(on.freeUntil).getTime();
    expect(Math.abs(freeUntil - (Date.now() + FREE_DAYS * DAY))).toBeLessThan(60 * 1000);
    expect((await get(owner, '/auth/me')).body.data.organization.apps).toEqual(['erp']);
    expect((await get(agent, '/auth/me')).body.data.organization.apps).toEqual(['erp']);
    expect(await AuditLog.countDocuments({ action: 'suite.app_on' })).toBe(1);
    expect((await get(owner, '/erp/summary')).status).toBe(200);

    expect((await post(owner, '/suite/erp/off')).body.data).toMatchObject({ on: false, available: true });
    expect((await get(owner, '/erp/summary')).body.code).toBe('APP_OFF');
    const again = (await post(owner, '/suite/erp/on')).body.data;
    expect(new Date(again.freeUntil).getTime()).toBe(freeUntil); // the free days do not start again
  });

  it('only gives ERP\'s numbers to members with its module', async () => {
    expect((await get(agent, '/erp/summary')).status).toBe(403);
    const changed = await OrganizationMember.updateOne({ userId: (await User.findOne({ email: 'suite-agent@example.com' }))._id }, { $push: { modules: 'erp' } });
    expect(changed.modifiedCount).toBe(1);
    expect((await get(agent, '/erp/summary')).status).toBe(200);
  });

  it('takes the app away with the early access, and the platform\'s page shows both', async () => {
    const row = (await early(false)).body.data;
    expect(row).toMatchObject({ early: [], apps: [] });
    expect(await app(owner, 'erp')).toMatchObject({ on: false, available: false, earlyAccess: false });
    expect((await get(owner, '/erp/summary')).body.code).toBe('APP_OFF');
    expect((await post(admin, `/platform/companies/${owner.data.organizationId}/actions`, { action: 'early', product: 'marketing', on: true })).status).toBe(409);
    expect((await post(admin, `/platform/companies/${owner.data.organizationId}/actions`, { action: 'early', product: 'erp' })).status).toBe(400);
  });
});

describe('The ERP\'s home numbers', () => {
  let owner;
  let organizationId;
  const at = (daysAgo) => new Date(Date.now() - daysAgo * DAY);
  let n = 0;
  const order = (fields) => {
    n += 1;
    return Order.create({ organizationId, number: `SO/T/${n}`, financialYear: '2026-27', stage: 'Received', ...fields });
  };

  beforeAll(async () => {
    owner = await login('erp-numbers@example.com');
    organizationId = new mongoose.Types.ObjectId(String(owner.data.organizationId));
    const Organization = require('../models/Organization'); // eslint-disable-line global-require
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'], 'suite.apps': [{ id: 'erp', on: true, since: new Date(), freeUntil: at(-90) }] } });

    await Product.create([
      { organizationId, name: 'Cotton yarn', unit: 'kg', pricePaise: 25000, stockQty: 40 },
      { organizationId, name: 'Dye red', unit: 'ltr', pricePaise: 50000, stockQty: 0 },
      { organizationId, name: 'Delivery', unit: 'trip', pricePaise: 100000 }, // a service: no stock kept
      { organizationId, name: 'Old item', pricePaise: 100, stockQty: 5, active: false },
    ]);
    const today = await order({ orderDate: new Date(), totals: { grandTotalPaise: 118000 } });
    const old = await order({ orderDate: at(45), totals: { grandTotalPaise: 50000 }, amountPaidPaise: 20000 });
    await order({ orderDate: new Date(), totals: { grandTotalPaise: 999900 }, stage: 'Cancelled' });
    await order({ orderDate: at(5), totals: { grandTotalPaise: 30000 }, amountPaidPaise: 30000 }); // paid
    await TaxInvoice.create([
      { organizationId, kind: 'invoice', number: 'INV/26-27/0001', financialYear: '2026-27', invoiceDate: new Date(), orderId: today._id, totals: { grandTotalPaise: 118000 }, billTo: { name: 'Kavya Textiles' } },
      { organizationId, kind: 'credit_note', number: 'CN/26-27/0001', financialYear: '2026-27', invoiceDate: new Date(), orderId: today._id, totals: { grandTotalPaise: 18000 } },
    ]);
    await Order.updateOne({ _id: old._id }, { $set: { billedPaise: 50000 } });
  });

  it('adds up today\'s and this month\'s sales, the money to come in by age, and the stock', async () => {
    const res = await api().get('/api/v1/erp/summary').set(bearer(owner.token));
    expect(res.status).toBe(200);
    const { sales, receivables, stock, recentInvoices } = res.body.data;
    expect(sales.billed.today).toEqual({ invoices: 1, creditNotes: 1, netPaise: 100000 });
    expect(sales.booked.today).toEqual({ count: 1, totalPaise: 118000 }); // the cancelled order does not count
    expect(receivables.count).toBe(2);
    expect(receivables.duePaise).toBe(118000 + 30000);
    expect(receivables.buckets['31-60']).toEqual({ count: 1, duePaise: 30000 });
    expect(stock).toMatchObject({ products: 3, tracked: 2, out: 1, units: 40, valueAtPricePaise: 40 * 25000 });
    expect(stock.lowest.map((p) => p.name)).toEqual(['Dye red', 'Cotton yarn']);
    expect(recentInvoices.map((i) => i.number).sort()).toEqual(['CN/26-27/0001', 'INV/26-27/0001']);
    expect(recentInvoices.find((i) => i.kind === 'invoice').party).toBe('Kavya Textiles');
  });

  it('never counts another company\'s numbers', async () => {
    const other = await login('erp-other@example.com');
    const Organization = require('../models/Organization'); // eslint-disable-line global-require
    await Organization.updateOne({ _id: other.data.organizationId }, { $set: { 'suite.early': ['erp'], 'suite.apps': [{ id: 'erp', on: true }] } });
    const res = await api().get('/api/v1/erp/summary').set(bearer(other.token));
    expect(res.body.data.receivables.count).toBe(0);
    expect(res.body.data.stock.products).toBe(0);
    expect(res.body.data.recentInvoices).toEqual([]);
  });
});
