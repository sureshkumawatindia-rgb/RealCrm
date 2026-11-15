const Product = require('../models/Product');
const tenantRepository = require('../repositories/tenantRepository');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { searchFilter, sortSpec } = require('../utils/listQuery');
const Organization = require('../models/Organization');
const suiteService = require('./suiteService');
const inventory = require('./inventoryService');

const SEARCH_FIELDS = ['name', 'category', 'sku'];
const SORTS = ['name', 'category', 'pricePaise', 'stockQty', 'createdAt'];

function serializeProduct(product) {
  return {
    id: product._id,
    name: product.name,
    sku: product.sku,
    category: product.category,
    description: product.description,
    unit: product.unit,
    hsnSac: product.hsnSac,
    pricePaise: product.pricePaise,
    gstRatePct: product.gstRatePct,
    moq: product.moq ?? null,
    stockQty: product.stockQty ?? null,
    images: product.images,
    active: product.active,
    inCatalog: Boolean(product.catalog?.include),
    catalog: { status: product.catalog?.status || (product.catalog?.include ? 'pending' : ''), error: product.catalog?.error || '', retailerId: product.catalog?.retailerId || '', syncedAt: product.catalog?.syncedAt || null },
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

const repo = (req) => tenantRepository(Product, req.tenant.organizationId);

async function findInOrg(req, id) {
  const product = await repo(req).findById(id);
  if (!product) throw httpError(404, 'NOT_FOUND', 'Product not found');
  return product;
}

async function list(req, query) {
  const filter = {
    ...searchFilter(query.q, SEARCH_FIELDS),
    ...(query.category && { category: query.category }),
    ...(query.active !== undefined && { active: query.active }),
  };
  const { items, pagination } = await repo(req).paginate(filter, query, { sort: sortSpec(query.sort, SORTS, { name: 1, _id: 1 }) });
  return { items: items.map(serializeProduct), pagination };
}

// "In the WhatsApp catalog" (Phase 8C): included products wait for the next catalog sync.
function catalogFields({ inCatalog, ...rest }) {
  return inCatalog === undefined ? rest : { ...rest, 'catalog.include': inCatalog, ...(inCatalog && { 'catalog.status': 'pending', 'catalog.error': '' }) };
}

// D157: does this company keep its stock in ERP's ledger?
async function erpStock(req) {
  const organization = await Organization.findById(req.tenant.organizationId).select('suite').lean();
  return suiteService.isOn(organization, 'erp');
}
const by = (req) => ({ memberId: req.member?._id, name: req.user?.name || req.user?.email || '' });

async function create(req, body) {
  const { inCatalog, ...fields } = body;
  const ledger = fields.stockQty > 0 && await erpStock(req);
  if (ledger) await inventory.ensureInventory(req.tenant.organizationId);
  const product = await repo(req).create({ ...fields, ...(ledger && { stockQty: 0, stockValuePaise: 0 }), ...(inCatalog && { catalog: { include: true, status: 'pending' } }), createdById: req.user._id });
  if (ledger) { // its first quantity is its opening stock, in the default godown
    const godown = await inventory.defaultGodown(req.tenant.organizationId);
    await inventory.post(req.tenant.organizationId, [{ productId: product._id, godownId: godown._id, quantity: fields.stockQty, kind: 'opening', loose: true, note: 'Added on Products' }], { by: by(req), ref: { kind: 'opening' } });
    await inventory.checkLowStock(req.tenant.organizationId, [product._id]);
  }
  await audit(req, { action: 'product.created', entityType: 'Product', entityId: product._id });
  return serializeProduct(ledger ? await repo(req).findById(product._id) : product);
}

async function update(req, id, patch) {
  const product = await findInOrg(req, id);
  const before = { pricePaise: product.pricePaise, gstRatePct: product.gstRatePct, stockQty: product.stockQty };
  // D157: with ERP on, a quantity typed here goes through the stock ledger, in the default godown: a
  // product's first quantity is its opening stock, a new one a stock count (in or out).
  const { stockQty, ...rest } = patch;
  let fields = patch;
  if (stockQty !== undefined && await erpStock(req)) {
    fields = rest;
    const current = typeof product.stockQty === 'number' ? product.stockQty : null;
    if (stockQty === null) {
      if ((current || 0) > inventory.EPSILON) throw httpError(409, 'USE_ERP_STOCK', `${product.name} has stock: take it out in ERP → Stock first.`);
      product.stockQty = undefined;
    } else {
      const diff = inventory.q3(stockQty - (current || 0));
      if (Math.abs(diff) > inventory.EPSILON) {
        if ((product.tracking || 'none') !== 'none') throw httpError(409, 'USE_ERP_STOCK', `${product.name} keeps ${product.tracking === 'batch' ? 'batches' : 'serial numbers'}: change its stock in ERP → Stock.`);
        await inventory.ensureInventory(req.tenant.organizationId);
        const godown = await inventory.defaultGodown(req.tenant.organizationId);
        if (current === null) await Product.updateOne({ _id: product._id }, { $set: { stockQty: 0, stockValuePaise: 0 } });
        await inventory.post(req.tenant.organizationId, [{
          productId: product._id, godownId: godown._id, quantity: diff, loose: true, note: 'Changed on Products',
          ...(current === null ? { kind: 'opening' } : { kind: diff > 0 ? 'adjust_in' : 'adjust_out', reason: 'count' }),
        }], { by: by(req), ref: { kind: current === null ? 'opening' : 'adjustment' } });
        await inventory.checkLowStock(req.tenant.organizationId, [product._id]);
        const latest = await Product.findById(product._id).select('stockQty stockValuePaise').lean();
        product.stockQty = latest.stockQty;
        product.stockValuePaise = latest.stockValuePaise;
      } else if (current === null) {
        product.stockQty = 0; // keeps stock from now on
        product.stockValuePaise = 0;
      }
    }
  }
  product.set(catalogFields(fields));
  // A change Meta shows (name, price, photo …) of a product in the catalog goes at the next sync.
  if (product.catalog?.include && product.catalog.status === 'synced' && ['name', 'description', 'pricePaise', 'gstRatePct', 'images', 'sku', 'stockQty', 'active'].some((field) => patch[field] !== undefined)) {
    product.set('catalog.status', 'pending');
  }
  await product.save();
  await audit(req, { action: 'product.updated', entityType: 'Product', entityId: product._id, changes: { before, after: patch } });
  return serializeProduct(product);
}

async function remove(req, id) {
  const product = await findInOrg(req, id);
  await product.softDelete();
  await audit(req, { action: 'product.deleted', entityType: 'Product', entityId: product._id });
}

module.exports = {
  list, create, update, remove, serializeProduct,
  get: async (req, id) => serializeProduct(await findInOrg(req, id)),
  findInOrg,
};
