// agreem360 ERP → Accounts (D160; docs/ERP.md section 7): the groups of the chart of accounts, as
// Tally's (so a CA reads them at once, and the Tally export keeps them). nature: where a group's
// ledgers sit — assets and liabilities on the balance sheet, income and expenses in profit & loss;
// trading: in the trading account (gross profit). A sub-group takes its parent's nature.
const GROUPS = Object.freeze([
  { key: 'capital', name: 'Capital Account', nature: 'liability' },
  { key: 'reserves', name: 'Reserves & Surplus', parent: 'capital' },
  { key: 'loans', name: 'Loans (Liability)', nature: 'liability' },
  { key: 'secured_loans', name: 'Secured Loans', parent: 'loans' },
  { key: 'unsecured_loans', name: 'Unsecured Loans', parent: 'loans' },
  { key: 'bank_od', name: 'Bank OD A/c', parent: 'loans' },
  { key: 'current_liabilities', name: 'Current Liabilities', nature: 'liability' },
  { key: 'duties_taxes', name: 'Duties & Taxes', parent: 'current_liabilities' },
  { key: 'provisions', name: 'Provisions', parent: 'current_liabilities' },
  { key: 'sundry_creditors', name: 'Sundry Creditors', parent: 'current_liabilities' },
  { key: 'suspense', name: 'Suspense A/c', nature: 'liability' },
  { key: 'fixed_assets', name: 'Fixed Assets', nature: 'asset' },
  { key: 'investments', name: 'Investments', nature: 'asset' },
  { key: 'current_assets', name: 'Current Assets', nature: 'asset' },
  { key: 'bank_accounts', name: 'Bank Accounts', parent: 'current_assets' },
  { key: 'cash_in_hand', name: 'Cash-in-Hand', parent: 'current_assets' },
  { key: 'deposits', name: 'Deposits (Asset)', parent: 'current_assets' },
  { key: 'loans_advances', name: 'Loans & Advances (Asset)', parent: 'current_assets' },
  { key: 'sundry_debtors', name: 'Sundry Debtors', parent: 'current_assets' },
  { key: 'sales_accounts', name: 'Sales Accounts', nature: 'income', trading: true },
  { key: 'direct_incomes', name: 'Direct Incomes', nature: 'income', trading: true },
  { key: 'indirect_incomes', name: 'Indirect Incomes', nature: 'income' },
  { key: 'purchase_accounts', name: 'Purchase Accounts', nature: 'expense', trading: true },
  { key: 'direct_expenses', name: 'Direct Expenses', nature: 'expense', trading: true },
  { key: 'indirect_expenses', name: 'Indirect Expenses', nature: 'expense' },
].map((group) => Object.freeze(group)));

const BY_KEY = new Map(GROUPS.map((g) => [g.key, g]));
const GROUP_KEYS = Object.freeze(GROUPS.map((g) => g.key));

// The group at the top (a sub-group's parent), with its nature and whether it is trading.
function primaryOf(key) {
  let group = BY_KEY.get(key);
  while (group?.parent) group = BY_KEY.get(group.parent);
  return group || null;
}
const natureOf = (key) => primaryOf(key)?.nature || null;
const isTrading = (key) => Boolean(BY_KEY.get(key)?.trading || primaryOf(key)?.trading);
const groupName = (key) => BY_KEY.get(key)?.name || key;

// The company's own ledgers, made once (systemKey): where the documents post. Their names follow the
// company's Tally settings where it set them (sales, GST, round off, bank, cash).
const SYSTEM_LEDGERS = Object.freeze({
  cash: { name: 'Cash', group: 'cash_in_hand', tally: 'cash' },
  bank: { name: 'Bank', group: 'bank_accounts', tally: 'bank' },
  sales: { name: 'Sales', group: 'sales_accounts', tally: 'sales' },
  sales_returns: { name: 'Sales Returns', group: 'sales_accounts' },
  purchase: { name: 'Purchase', group: 'purchase_accounts' },
  purchase_returns: { name: 'Purchase Returns', group: 'purchase_accounts' },
  output_cgst: { name: 'Output CGST', group: 'duties_taxes', tally: 'cgst', duty: 'Central Tax' },
  output_sgst: { name: 'Output SGST', group: 'duties_taxes', tally: 'sgst', duty: 'State Tax' },
  output_igst: { name: 'Output IGST', group: 'duties_taxes', tally: 'igst', duty: 'Integrated Tax' },
  input_cgst: { name: 'Input CGST', group: 'duties_taxes', duty: 'Central Tax' },
  input_sgst: { name: 'Input SGST', group: 'duties_taxes', duty: 'State Tax' },
  input_igst: { name: 'Input IGST', group: 'duties_taxes', duty: 'Integrated Tax' },
  rcm_payable: { name: 'GST Payable on Reverse Charge', group: 'duties_taxes' },
  round_off: { name: 'Round Off', group: 'indirect_expenses', tally: 'roundOff' },
  walk_in: { name: 'Walk-in Customers', group: 'sundry_debtors' },
  capital: { name: 'Capital', group: 'capital' },
});

// Everyday expense and income ledgers a new company starts with (it adds its own).
const STARTER_LEDGERS = Object.freeze([
  ['Rent', 'indirect_expenses'], ['Salaries', 'indirect_expenses'], ['Electricity', 'indirect_expenses'],
  ['Telephone & Internet', 'indirect_expenses'], ['Travelling', 'indirect_expenses'], ['Office Expenses', 'indirect_expenses'],
  ['Bank Charges', 'indirect_expenses'], ['Repairs & Maintenance', 'indirect_expenses'], ['Freight Outward', 'indirect_expenses'],
  ['Freight Inward', 'direct_expenses'], ['Wages', 'direct_expenses'], ['Interest Received', 'indirect_incomes'],
  ['Discount Received', 'indirect_incomes'],
]);

module.exports = { GROUPS, GROUP_KEYS, primaryOf, natureOf, isTrading, groupName, SYSTEM_LEDGERS, STARTER_LEDGERS };
