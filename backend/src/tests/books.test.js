jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const User = require('../models/User');
const { indiaDate } = require('../utils/dates');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// agreem360 ERP → Accounts (Phase 1E of docs/SUITE_10_PHASES_PLAN.md; D160, docs/ERP.md section 7):
// documents post themselves (sales, credit notes, receipts, purchase bills, payments to suppliers);
// expenses, receipts, contras and journals by hand; ledgers and statements; the trial balance, profit
// & loss (stock from the stock ledger) and a balance sheet that balances; outstanding by bill and age;
// GSTR-1, GSTR-3B and the ITC register; bank reconciliation from a statement; who may do what.
//
// The story (paise): opening stock 5 almirahs at ₹6,000 (₹30,000, brought in). Gupta Furniture (a
// GSTIN in Rajasthan) buys 2 at ₹10,000 + 18% (₹23,600) and pays ₹10,000 by UPI; a walk-in buys 1 in
// cash (₹11,800). Shree Steel bills 3 at ₹6,500 + 18% (₹23,010), goods in, and is paid ₹10,000 by bank.
// Rent ₹10,000 + 18% from the bank; ₹50,000 capital into the bank; ₹10,000 cash into the bank;
// Gupta sends 1 back (credit note ₹11,800).
describe('ERP accounts', () => {
  let owner;
  let organizationId;
  const get = (url, who = owner) => api().get(`/api/v1${url}`).set(bearer(who.token));
  const post = (url, body = {}, who = owner) => api().post(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const patch = (url, body, who = owner) => api().patch(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const today = indiaDate(0);
  const month = today.slice(0, 7);
  let ledgers;
  const ledger = (name) => ledgers.find((l) => l.name === name);
  const refresh = async () => { ledgers = (await get('/erp/books/ledgers')).body.data.ledgers; };
  let almirah;
  let gupta;
  let saleA;
  let shree;
  let bill;

  beforeAll(async () => {
    owner = await login('books-owner@example.com');
    organizationId = owner.data.organizationId;
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'], gstin: '08AAACR5055K1Z7', address: 'Station Road, Jaipur', name: 'Rathore Furniture' } });
    expect((await post('/suite/erp/on')).status).toBe(200);
    almirah = (await post('/products', { name: 'Steel almirah', unit: 'pcs', pricePaise: 1000000, gstRatePct: 18, hsnSac: '9403' })).body.data;
    await post('/erp/stock/opening', { productId: almirah.id, quantity: 5, unitCostPaise: 600000 });
    gupta = (await post('/contacts', { name: 'Gupta Furniture', phone: '9829011111', gstin: '08AAAPG1234C1Z2', city: 'Jaipur' })).body.data;

    saleA = (await post('/erp/counter', { customer: { contactId: gupta.id }, items: [{ productId: almirah.id, quantity: 2 }], payment: { method: 'upi', amountPaise: 1000000, reference: 'UPI-1' } })).body.data;
    await post('/erp/counter', { items: [{ productId: almirah.id, quantity: 1 }], payment: { method: 'cash', amountPaise: 1180000 } });
    shree = (await post('/erp/suppliers', { name: 'Shree Steel', gstin: '08ABCDE1234F1Z5' })).body.data;
    bill = (await post('/erp/purchase-bills', { supplierId: shree.id, supplierInvoiceNo: 'SS-9', billDate: today, receiveGoods: true, items: [{ productId: almirah.id, quantity: 3, unitPricePaise: 650000 }] })).body.data;
    await post('/erp/supplier-payments', { supplierId: shree.id, amountPaise: 1000000, mode: 'bank' });
  });

  it('has the company\'s own ledgers in Tally\'s groups, and the documents posted themselves', async () => {
    await refresh();
    expect(ledger('Cash')).toMatchObject({ group: 'cash_in_hand', systemKey: 'cash', balancePaise: 1180000 });
    expect(ledger('Sales')).toMatchObject({ group: 'sales_accounts', balancePaise: -3000000 });
    expect(ledger('Output CGST')).toMatchObject({ group: 'duties_taxes', balancePaise: -270000 });
    expect(ledger('Rent')).toMatchObject({ group: 'indirect_expenses', balancePaise: 0 });
    expect(ledger('Gupta Furniture')).toMatchObject({ group: 'sundry_debtors', balancePaise: 1360000, party: { kind: 'customer', contactId: gupta.id } });
    expect(ledger('Shree Steel')).toMatchObject({ group: 'sundry_creditors', balancePaise: -1301000 });
    const vouchers = (await get('/erp/books/vouchers')).body.data.items;
    expect(vouchers.map((v) => v.type).sort()).toEqual(['payment', 'purchase', 'receipt', 'receipt', 'sales', 'sales']);
    const sale = vouchers.find((v) => v.number === saleA.invoice.number);
    expect(sale.lines.map((l) => [l.ledger, l.debitPaise, l.creditPaise])).toEqual([
      ['Gupta Furniture', 2360000, 0], ['Sales', 0, 2000000], ['Output CGST', 0, 180000], ['Output SGST', 0, 180000],
    ]);
    const purchase = vouchers.find((v) => v.type === 'purchase');
    expect(purchase.lines.map((l) => [l.ledger, l.debitPaise, l.creditPaise])).toEqual([
      ['Purchase', 1950000, 0], ['Input CGST', 175500, 0], ['Input SGST', 175500, 0], ['Shree Steel', 0, 2301000],
    ]);
    expect(purchase.manual).toBe(false);
  });

  it('takes expenses, receipts, contras and journals by hand — balanced, and on the right ledgers', async () => {
    const rent = await post('/erp/books/expenses', { ledgerId: ledger('Rent').id, paidFromId: ledger('Bank').id, amountPaise: 1000000, gstRatePct: 18, narration: 'Shop rent' });
    expect(rent.status).toBe(201);
    expect(rent.body.data).toMatchObject({ type: 'payment', totalPaise: 1180000 });
    expect(rent.body.data.number).toMatch(/^PV\/\d\d-\d\d\/0001$/);
    expect(rent.body.data.lines.map((l) => [l.ledger, l.debitPaise, l.creditPaise])).toEqual([['Rent', 1000000, 0], ['Input CGST', 90000, 0], ['Input SGST', 90000, 0], ['Bank', 0, 1180000]]);
    const capital = await post('/erp/books/vouchers', { type: 'receipt', narration: 'Capital brought in', lines: [{ ledgerId: ledger('Bank').id, debitPaise: 5000000 }, { ledgerId: ledger('Capital').id, creditPaise: 5000000 }] });
    expect(capital.body.data.number).toMatch(/^RV\/\d\d-\d\d\/0001$/);
    const contra = await post('/erp/books/vouchers', { type: 'contra', lines: [{ ledgerId: ledger('Bank').id, debitPaise: 1000000 }, { ledgerId: ledger('Cash').id, creditPaise: 1000000 }] });
    expect(contra.status).toBe(201);
    expect((await post('/erp/books/vouchers', { type: 'journal', lines: [{ ledgerId: ledger('Rent').id, debitPaise: 100 }, { ledgerId: ledger('Cash').id, creditPaise: 99 }] })).body.code).toBe('NOT_BALANCED');
    expect((await post('/erp/books/vouchers', { type: 'contra', lines: [{ ledgerId: ledger('Rent').id, debitPaise: 100 }, { ledgerId: ledger('Cash').id, creditPaise: 100 }] })).body.code).toBe('CONTRA_CASH_BANK');
    expect((await post('/erp/books/vouchers', { type: 'payment', lines: [{ ledgerId: ledger('Rent').id, debitPaise: 100 }, { ledgerId: ledger('Capital').id, creditPaise: 100 }] })).body.code).toBe('PAYMENT_CASH_BANK');
    expect((await post('/erp/books/vouchers', { type: 'journal', lines: [{ ledgerId: ledger('Rent').id, debitPaise: 100, creditPaise: 100 }, { ledgerId: ledger('Cash').id, creditPaise: 100 }] })).body.code).toBe('ONE_SIDE');
    // A sales return: the credit note posts itself.
    expect((await post('/erp/returns', { invoiceId: saleA.invoice.id, lines: [{ index: 0, quantity: 1 }], reason: 'Dent' })).status).toBe(201);
    await refresh();
    expect(ledger('Bank').balancePaise).toBe(4820000);
    expect(ledger('Cash').balancePaise).toBe(180000);
    expect(ledger('Gupta Furniture').balancePaise).toBe(180000);
    expect(ledger('Sales Returns').balancePaise).toBe(1000000);
  });

  it('a ledger\'s statement runs its balance; the cash book is the cash ledger\'s', async () => {
    const cash = (await get(`/erp/books/ledgers/${ledger('Cash').id}/statement`)).body.data;
    expect(cash.rows.map((r) => [r.type, r.debitPaise, r.creditPaise, r.balancePaise])).toEqual([['receipt', 1180000, 0, 1180000], ['contra', 0, 1000000, 180000]]);
    expect(cash.rows[1].particulars).toBe('Bank');
    expect(cash).toMatchObject({ openingPaise: 0, closingPaise: 180000 });
  });

  it('the trial balance agrees; profit & loss counts stock from the stock ledger; the balance sheet balances', async () => {
    const tb = (await get('/erp/books/trial-balance')).body.data;
    expect(tb.debitPaise).toBe(9661000);
    expect(tb.creditPaise).toBe(9661000);
    expect(tb.openingDifferencePaise).toBe(0);
    const pl = (await get('/erp/books/profit-loss')).body.data;
    expect(pl.totals).toMatchObject({ sales: 2000000, purchases: 1950000, indirectExpenses: 1000000 });
    expect(pl).toMatchObject({ openingStockPaise: 0, broughtInPaise: 3000000, closingStockPaise: 3750000, grossProfitPaise: 800000, netProfitPaise: -200000 });
    const bs = (await get('/erp/books/balance-sheet')).body.data;
    expect(bs.assetsPaise).toBe(8930000);
    expect(bs.liabilitiesPaise).toBe(8930000);
    const capital = bs.liabilities.find((g) => g.key === 'capital');
    expect(capital.items.map((i) => [i.name, i.amountPaise])).toEqual([['Capital', 5000000], ['Stock brought in', 3000000]]);
    expect(bs.liabilities.find((g) => g.key === 'profit').amountPaise).toBe(-200000);
    expect(bs.assets.find((g) => g.key === 'current_assets').items[0]).toMatchObject({ name: 'Closing stock', amountPaise: 3750000 });
  });

  it('shows what is outstanding by bill and age, for customers and suppliers', async () => {
    const owed = (await get('/erp/books/outstanding?kind=customer')).body.data;
    expect(owed.duePaise).toBe(180000);
    expect(owed.parties).toEqual([expect.objectContaining({ name: 'Gupta Furniture', duePaise: 180000, bills: [expect.objectContaining({ number: saleA.invoice.number, duePaise: 180000, bucket: '0-30' })] })]);
    const toPay = (await get('/erp/books/outstanding?kind=supplier')).body.data;
    expect(toPay.parties).toEqual([expect.objectContaining({ name: 'Shree Steel', duePaise: 1301000 })]);
  });

  it('gives GSTR-1, GSTR-3B and the ITC register of the month', async () => {
    const g1 = (await get(`/erp/books/gstr1?month=${month}`)).body.data;
    expect(g1.b2b).toEqual([expect.objectContaining({ gstin: '08AAAPG1234C1Z2', number: saleA.invoice.number, ratePct: 18, taxablePaise: 2000000, cgstPaise: 180000, sgstPaise: 180000 })]);
    expect(g1.b2cs).toEqual([expect.objectContaining({ placeOfSupply: '08-Rajasthan', ratePct: 18, taxablePaise: 1000000, cgstPaise: 90000 })]);
    expect(g1.cdnr).toEqual([expect.objectContaining({ gstin: '08AAAPG1234C1Z2', originalNumber: saleA.invoice.number, taxablePaise: 1000000 })]);
    expect(g1.hsn).toEqual([expect.objectContaining({ hsnSac: '9403', quantity: 2, taxablePaise: 2000000 })]);
    expect(g1.docs.invoices.count).toBe(2);
    const csv = await get(`/erp/books/gstr1.csv?month=${month}&table=b2b`);
    expect(csv.text).toContain('GSTIN of recipient');
    expect(csv.text).toContain('20000.00');
    const g3 = (await get(`/erp/books/gstr3b?month=${month}`)).body.data;
    expect(g3.outward).toMatchObject({ taxablePaise: 2000000, cgstPaise: 180000, sgstPaise: 180000 });
    expect(g3.itc.total).toMatchObject({ cgstPaise: 265500, sgstPaise: 265500 });
    expect(g3.toPayPaise).toMatchObject({ cgstPaise: 0, sgstPaise: 0 });
    expect(g3.carryForwardPaise).toMatchObject({ cgstPaise: 85500 });
    const itc = (await get(`/erp/books/itc?month=${month}`)).body.data;
    expect(itc.rows.map((r) => [r.kind, r.cgstPaise])).toEqual(expect.arrayContaining([['bill', 175500], ['expense', 90000]]));
    expect(itc.totals.cgstPaise).toBe(265500);
  });

  it('reconciles the bank: statement lines match the books; what only the bank knew becomes a voucher', async () => {
    const bank = ledger('Bank');
    const rows = [
      { date: today, description: 'UPI GUPTA FURNITURE', amountPaise: 1000000 },
      { date: today, description: 'CAPITAL', amountPaise: 5000000 },
      { date: today, description: 'RENT', amountPaise: -1180000 },
      { date: today, description: 'SMS CHARGES', amountPaise: -2500, balancePaise: 4818500 },
    ];
    const imported = (await post(`/erp/books/bank/${bank.id}/statement`, { rows })).body.data;
    expect(imported).toEqual({ added: 4, skipped: 0, matched: 3 });
    expect((await post(`/erp/books/bank/${bank.id}/statement`, { rows })).body.data).toMatchObject({ added: 0, skipped: 4 });
    let rec = (await get(`/erp/books/bank/${bank.id}`)).body.data;
    const charges = rec.statement.find((l) => l.description === 'SMS CHARGES');
    expect(charges.status).toBe('open');
    const made = (await post(`/erp/books/bank/lines/${charges.id}/voucher`, { ledgerId: ledger('Bank Charges').id })).body.data;
    expect(made.voucher).toMatchObject({ type: 'payment', totalPaise: 2500 });
    rec = (await get(`/erp/books/bank/${bank.id}`)).body.data;
    expect(rec.summary).toMatchObject({ bookBalancePaise: 4817500, notClearedPaise: 1000000, notPresentedPaise: 1000000, bankBalancePaise: 4817500, statementBalancePaise: 4818500, openLines: 0 });
    expect(rec.bookOpen.map((l) => [l.type, l.amountPaise]).sort()).toEqual([['contra', 1000000], ['payment', -1000000]]);
  });

  it('a voucher entered by hand is cancelled (a document\'s goes with its document); a cancelled bill takes its voucher with it', async () => {
    const vouchers = (await get('/erp/books/vouchers?type=contra')).body.data.items;
    expect((await post(`/erp/books/vouchers/${vouchers[0].id}/cancel`, { reason: 'Typed twice' })).body.data.status).toBe('cancelled');
    const sale = (await get('/erp/books/vouchers?type=sales')).body.data.items[0];
    expect((await post(`/erp/books/vouchers/${sale.id}/cancel`)).body.code).toBe('FROM_DOCUMENT');
    // A purchase bill with nothing else on it, cancelled.
    const extra = (await post('/erp/purchase-bills', { supplierId: shree.id, supplierInvoiceNo: 'SS-10', billDate: today, items: [{ name: 'Polish', quantity: 1, unitPricePaise: 50000, gstRatePct: 18 }] })).body.data;
    expect((await get('/erp/books/vouchers?type=purchase')).body.data.items.map((v) => v.number)).toContain(extra.number);
    await post(`/erp/purchase-bills/${extra.id}/cancel`, { reason: 'Wrong supplier' });
    expect((await get('/erp/books/vouchers?type=purchase&status=cancelled')).body.data.items.map((v) => v.number)).toEqual([extra.number]);
    const tb = (await get('/erp/books/trial-balance')).body.data;
    expect(tb.debitPaise).toBe(tb.creditPaise);
    const bs = (await get('/erp/books/balance-sheet')).body.data;
    expect(bs.assetsPaise).toBe(bs.liabilitiesPaise);
  });

  it('keeps the company\'s own ledgers in their place, takes new ones, and openings show their difference', async () => {
    expect((await patch(`/erp/books/ledgers/${ledger('Sales').id}`, { group: 'indirect_incomes' })).body.code).toBe('LEDGER_FIXED');
    expect((await post('/erp/books/ledgers', { name: 'Cash', group: 'cash_in_hand' })).body.code).toBe('LEDGER_EXISTS');
    const loan = (await post('/erp/books/ledgers', { name: 'HDFC Loan', group: 'secured_loans', openingPaise: -2000000 })).body.data;
    expect(loan).toMatchObject({ nature: 'liability', primaryGroup: 'loans', balancePaise: -2000000 });
    const tb = (await get('/erp/books/trial-balance')).body.data;
    expect(tb.openingDifferencePaise).toBe(-2000000);
    expect(tb.debitPaise).toBe(tb.creditPaise);
    const bs = (await get('/erp/books/balance-sheet')).body.data;
    expect(bs.liabilities.find((g) => g.key === 'opening_difference').amountPaise).toBe(-2000000);
    expect(bs.assetsPaise).toBe(bs.liabilitiesPaise);
  });

  it('the Tally export carries the books too: purchases, payments, journals and their ledgers', async () => {
    const summary = (await get(`/tally?from=${today}&to=${today}`)).body.data;
    expect(summary.books.vouchers).toBeGreaterThanOrEqual(5);
    const masters = await get(`/tally/export?from=${today}&to=${today}&part=books-ledgers`);
    expect(masters.status).toBe(200);
    expect(masters.text).toContain('<LEDGER NAME="Shree Steel" ACTION="Create">');
    expect(masters.text).toContain('<PARENT>Sundry Creditors</PARENT>');
    expect(masters.text).toContain('<PARTYGSTIN>08ABCDE1234F1Z5</PARTYGSTIN>');
    expect(masters.text).toContain('<GSTDUTYHEAD>Central Tax</GSTDUTYHEAD>');
    const vouchers = (await get(`/tally/export?from=${today}&to=${today}&part=books-vouchers`)).text;
    expect(vouchers).toContain('VCHTYPE="Purchase"');
    expect(vouchers).toContain('VCHTYPE="Payment"');
    expect(vouchers).toContain('VCHTYPE="Receipt"'); // the capital brought in (the contra was cancelled)
    expect(vouchers).not.toContain('VCHTYPE="Sales"'); // the sales part has them
    expect(vouchers).toContain('<LEDGERNAME>Rent</LEDGERNAME>');
  });

  it('needs the ERP accounts module; cancelling needs the right to delete; another company sees none', async () => {
    const agent = await inviteAndJoin(owner.token, 'books-agent@example.com');
    expect((await get('/erp/books/ledgers', agent)).status).toBe(403);
    const user = await User.findOne({ email: 'books-agent@example.com' });
    await OrganizationMember.updateOne({ userId: user._id, organizationId }, { $set: { modules: ['books'] } });
    expect((await get('/erp/books/trial-balance', agent)).status).toBe(200);
    const voucher = (await post('/erp/books/vouchers', { type: 'contra', lines: [{ ledgerId: ledger('Bank').id, debitPaise: 100 }, { ledgerId: ledger('Cash').id, creditPaise: 100 }] }, agent)).body.data;
    expect((await post(`/erp/books/vouchers/${voucher.id}/cancel`, {}, agent)).status).toBe(403);

    const other = await login('books-other@example.com');
    await Organization.updateOne({ _id: other.data.organizationId }, { $set: { 'suite.early': ['erp'] } });
    await post('/suite/erp/on', {}, other);
    expect((await get('/erp/books/vouchers', other)).body.data.items).toEqual([]);
    expect((await get(`/erp/books/ledgers/${ledger('Bank').id}/statement`, other)).status).toBe(404);
    expect((await get(`/erp/books/vouchers/${voucher.id}`, other)).status).toBe(404);
  });
});
