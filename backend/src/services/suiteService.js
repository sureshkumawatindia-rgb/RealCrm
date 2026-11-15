const Organization = require('../models/Organization');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { PRODUCTS, APP_IDS, FREE_DAYS, productOf } = require('../constants/suiteProducts');

// The agreem360 apps of a company (D156; docs/SUITE_10_PHASES_PLAN.md section 2). The CRM is always
// on; every other product is turned on in Settings → Apps by an owner or admin — a live product by
// any company, one in early access (beta) only by the companies the platform admin gave it to —
// and is free for its first FREE_DAYS. Turning it off hides it and keeps its data.

const DAY_MS = 24 * 60 * 60 * 1000;
const appRecord = (organization, id) => (organization?.suite?.apps || []).find((app) => app.id === id) || null;
const hasEarlyAccess = (organization, id) => (organization?.suite?.early || []).includes(id);

// May this company use this product now? (its status, and for beta its early access)
function usable(organization, product) {
  if (!product) return false;
  if (product.always) return true;
  if (product.status === 'live') return true;
  return product.status === 'beta' && hasEarlyAccess(organization, product.id);
}

// Is the product on for this company, and may it be used? (the CRM: always)
function isOn(organization, id) {
  const product = productOf(id);
  if (!product) return false;
  if (product.always) return true;
  return Boolean(appRecord(organization, id)?.on) && usable(organization, product);
}

// The ids of the products a company uses now (for every page's menu: /auth/me).
const onIds = (organization) => APP_IDS.filter((id) => isOn(organization, id));

// GET /suite — every product with where this company stands.
function describe(organization, now = new Date()) {
  return PRODUCTS.map((product) => {
    const record = appRecord(organization, product.id);
    const on = isOn(organization, product.id);
    return {
      id: product.id,
      short: product.short,
      icon: product.icon,
      status: product.status,
      home: product.home,
      always: product.always,
      on,
      // Can be turned on by an owner or admin now.
      available: !product.always && !on && usable(organization, product),
      earlyAccess: product.status === 'beta' && hasEarlyAccess(organization, product.id),
      since: record?.since || null,
      freeUntil: on && record?.freeUntil ? record.freeUntil : null,
      freeDaysLeft: on && record?.freeUntil ? Math.max(0, Math.ceil((new Date(record.freeUntil) - now) / DAY_MS)) : null,
    };
  });
}

async function organizationOf(req) {
  const organization = await Organization.findById(req.tenant.organizationId).select('suite');
  if (!organization) throw httpError(404, 'NOT_FOUND', 'Company not found');
  return organization;
}

async function list(req) {
  return describe(await organizationOf(req));
}

const appOrThrow = (id) => {
  const product = productOf(id);
  if (!product || product.always) throw httpError(404, 'NOT_FOUND', 'There is no such app.');
  return product;
};

// POST /suite/:id/on — owners and admins. The first time starts its free days.
async function turnOn(req, id) {
  const product = appOrThrow(id);
  const organization = await organizationOf(req);
  if (product.status === 'coming') throw httpError(409, 'COMING_SOON', `${product.short} is coming soon.`);
  if (!usable(organization, product)) {
    throw httpError(403, 'EARLY_ACCESS_ONLY', `${product.short} is in early access. Ask agreem360 support to try it.`);
  }
  const now = new Date();
  const record = appRecord(organization, id);
  if (record?.on) return describe(organization).find((item) => item.id === id);
  if (record) {
    record.on = true;
  } else {
    organization.set('suite.apps', [...(organization.suite?.apps || []), {
      id, on: true, since: now, freeUntil: new Date(now.getTime() + FREE_DAYS * DAY_MS), by: req.user?.email || '',
    }]);
  }
  await organization.save();
  await audit(req, { action: 'suite.app_on', entityType: 'Organization', entityId: organization._id, changes: { app: id, first: !record } });
  // D157: every product's quantity goes into ERP's stock ledger (and catches up after a time off).
  if (id === 'erp') await require('./inventoryService').ensureInventory(organization._id, { force: true }); // eslint-disable-line global-require
  return describe(organization).find((item) => item.id === id);
}

// POST /suite/:id/off — owners and admins. Its data stays; turning it on again goes on from there.
async function turnOff(req, id) {
  appOrThrow(id);
  const organization = await organizationOf(req);
  const record = appRecord(organization, id);
  if (record?.on) {
    record.on = false;
    await organization.save();
    await audit(req, { action: 'suite.app_off', entityType: 'Organization', entityId: organization._id, changes: { app: id } });
  }
  return describe(organization).find((item) => item.id === id);
}

// The platform admin page: give or take early access to a product in beta. Taking it away turns
// the app off too (its data stays).
async function setEarlyAccess(organization, id, on) {
  const product = appOrThrow(id);
  if (product.status !== 'beta') throw httpError(409, 'NOT_IN_BETA', `${product.short} is not in early access.`);
  const early = new Set(organization.suite?.early || []);
  if (on) early.add(id);
  else early.delete(id);
  organization.set('suite.early', [...early]);
  if (!on) {
    const record = appRecord(organization, id);
    if (record) record.on = false;
  }
  await organization.save();
  return [...early];
}

// Route guard: this company has the app on (else 403 APP_OFF), e.g. router.use(requireApp('erp')).
function requireApp(id) {
  return async (req, res, next) => {
    try {
      const organization = await Organization.findById(req.tenant.organizationId).select('suite').lean();
      if (isOn(organization, id)) return next();
      const product = productOf(id);
      return next(httpError(403, 'APP_OFF', `${product?.short || id} is not turned on for this company. An owner or admin can turn it on in Settings → Apps.`));
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = { list, describe, turnOn, turnOff, setEarlyAccess, requireApp, isOn, onIds, usable };
