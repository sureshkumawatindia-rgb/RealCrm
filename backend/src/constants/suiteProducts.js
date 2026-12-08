// The agreem360 suite (D155, D156; docs/SUITE_10_PHASES_PLAN.md): the CRM and the ten products of
// the plan, in its order. Everything that shows a product reads this list — the app switcher,
// Settings → Apps, the platform admin page, the home page and agreem360's own website — so a
// product changes its status here only.
//
// status:
//   coming  only on the website, as "Coming soon"; no company can turn it on.
//   beta    early access: the companies the platform admin gave it to can turn it on.
//   live    every company can turn it on.
// The CRM is always on. A product turned on is free for its first FREE_DAYS (the plan's "3 months
// free"); its prices come at its launch (the owner's numbers, as D125).
// Names: the short name is the same in every language (as on the website); the full name and the
// line are the website's texts (lp.prod.<id>.full, lp.prod.<id>.* in i18n).

const SUITE_STATUSES = Object.freeze(['coming', 'beta', 'live']);
const FREE_DAYS = 90;

const PRODUCTS = Object.freeze([
  { id: 'crm', short: 'CRM', icon: 'fa-address-book', status: 'live', home: 'dashboard.html', always: true },
  // Phase 1 (D156 onwards): the modules its pages need; more come with each checkpoint.
  // erp: its home's numbers; inventory: stock, godowns and their reports (D157); purchase: suppliers,
  // purchase orders, goods receipts, bills, debit notes and payments (D158); sales: the counter bill,
  // delivery challans, sales returns and price lists (D159); books: the accounts — ledgers, vouchers,
  // statements, GST summaries, bank reconciliation (D160); manufacturing: bills of materials and
  // production orders (D162).
  { id: 'erp', short: 'ERP', icon: 'fa-boxes-stacked', status: 'beta', home: 'erp.html', modules: ['erp', 'inventory', 'purchase', 'sales', 'books', 'manufacturing'] },
  { id: 'marketing', short: 'Marketing', icon: 'fa-bullhorn', status: 'coming' },
  { id: 'hrm', short: 'HRM', icon: 'fa-id-badge', status: 'coming' },
  { id: 'scm', short: 'SCM', icon: 'fa-truck-ramp-box', status: 'coming' },
  { id: 'pm', short: 'PM', icon: 'fa-diagram-project', status: 'coming' },
  { id: 'bi', short: 'BI', icon: 'fa-chart-column', status: 'coming' },
  { id: 'cms', short: 'CMS', icon: 'fa-globe', status: 'coming' },
  { id: 'lms', short: 'LMS', icon: 'fa-graduation-cap', status: 'coming' },
  { id: 'itsm', short: 'ITSM', icon: 'fa-laptop-medical', status: 'coming' },
  { id: 'bpm', short: 'BPM', icon: 'fa-sitemap', status: 'coming' },
].map((product) => Object.freeze({ modules: [], always: false, home: '', ...product })));

const PRODUCT_IDS = Object.freeze(PRODUCTS.map((product) => product.id));
// The products a company turns on or off (all but the CRM).
const APP_IDS = Object.freeze(PRODUCTS.filter((product) => !product.always).map((product) => product.id));
// The permission modules that belong to a product (not to the CRM's menu of pages).
const SUITE_MODULES = Object.freeze(PRODUCTS.flatMap((product) => product.modules));

const productOf = (id) => PRODUCTS.find((product) => product.id === id) || null;

module.exports = { SUITE_STATUSES, FREE_DAYS, PRODUCTS, PRODUCT_IDS, APP_IDS, SUITE_MODULES, productOf };
