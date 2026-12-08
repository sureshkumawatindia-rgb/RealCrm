// Roles, modules and the permission rules shared by middleware, services and tests.
const { SUITE_MODULES } = require('./suiteProducts');
// Module keys match the "Account Champions" access grid (crm/frontend/js/accounts.js MODULES).

const ROLES = Object.freeze(['owner', 'admin', 'agent', 'viewer']);
const INVITABLE_ROLES = Object.freeze(['admin', 'agent', 'viewer']);

const MODULES = Object.freeze([
  'dashboard', 'customers', 'leads', 'accounts', 'deals', 'tasks', 'calendar', 'marketing',
  'automation', 'support', 'reports', 'insights', 'documents', 'products', 'settings', 'inbox',
  'projects', // D92
  'erp', // D156: agreem360 ERP (constants/suiteProducts.js), with the app on for the company
  'inventory', // D157: ERP's stock — godowns, the stock ledger, entries and reports
  'purchase', // D158: ERP's purchase — suppliers, purchase orders, goods receipts, bills and payments
  'sales', // D159: ERP's sales — the counter bill, delivery challans, sales returns, price lists
  'books', // D160: ERP's accounts — ledgers, vouchers, statements, GST summaries, bank reconciliation
  'manufacturing', // D162: ERP's manufacturing — bills of materials, production orders
]);

// The page names the Account Champions grid shows (old browser data stored these labels).
const MODULE_LABELS = Object.freeze({
  dashboard: 'Dashboard', customers: 'Customers', leads: 'Leads', accounts: 'Accounts', deals: 'Deals',
  tasks: 'Tasks', calendar: 'Calendar', marketing: 'Marketing', automation: 'Sales Automation', support: 'Support',
  reports: 'Reports & Analytics', insights: 'AI Insights', documents: 'Documents', products: 'Products', settings: 'Settings',
  inbox: 'Inbox', projects: 'Projects', erp: 'ERP', inventory: 'Stock', purchase: 'Purchase', sales: 'ERP sales', books: 'ERP accounts', manufacturing: 'Manufacturing',
});

const ACTIONS = Object.freeze(['view', 'create', 'edit', 'delete']);

// Extra grants for agents/viewers: "<module>:delete" and "<module>:view_all" (see every record,
// not only assigned ones). Owners and admins have all of them implicitly.
const PERMISSION_PATTERN = new RegExp(`^(${MODULES.join('|')}):(delete|view_all)$`);

const DEFAULT_MODULES = Object.freeze({
  agent: ['dashboard', 'inbox', 'customers', 'leads', 'deals', 'tasks', 'calendar', 'support', 'documents', 'products', 'projects'],
  viewer: ['dashboard', 'customers', 'leads', 'deals', 'reports'],
});

// The company menu (D76, Settings → Team & Access): pages a company may switch off for everyone.
// Dashboard, Customers and Settings are always on. The suite's own modules (ERP …) come and go with
// their app (Settings → Apps, D156), not with this list.
const ALWAYS_ON_MODULES = Object.freeze(['dashboard', 'customers', 'settings']);
const HIDEABLE_MODULES = Object.freeze(MODULES.filter((module) => !ALWAYS_ON_MODULES.includes(module) && !SUITE_MODULES.includes(module)));

function isManager(member) {
  return member?.role === 'owner' || member?.role === 'admin';
}

function can(member, module, action) {
  if (!member || member.status !== 'active') return false;
  if (isManager(member)) return true;
  if (!member.modules?.includes(module)) return false;
  if (action === 'view') return true;
  if (member.role === 'viewer') return false;
  if (action === 'delete') return member.permissions?.includes(`${module}:delete`) || false;
  return true;
}

function canViewAll(member, module) {
  return isManager(member) || member?.permissions?.includes(`${module}:view_all`) || false;
}

module.exports = {
  ROLES, INVITABLE_ROLES, MODULES, MODULE_LABELS, ACTIONS, PERMISSION_PATTERN, DEFAULT_MODULES, ALWAYS_ON_MODULES, HIDEABLE_MODULES,
  isManager, can, canViewAll,
};
