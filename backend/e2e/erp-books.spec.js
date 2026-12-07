const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// agreem360 ERP → Accounts in a browser (D160; docs/ERP.md section 7): the day book with the
// documents' own vouchers, a receipt typed in with the ledger picker, an expense with GST, a bank
// ledger with an opening balance, the trial balance / profit & loss / balance sheet, outstanding by
// bill, GSTR-1 / GSTR-3B / the ITC register, a bank statement brought in from a CSV and matched,
// ERP's books in the Tally export, and the voucher form and statements on a phone.
//
// The story: 5 almirahs in stock at ₹6,000; Gupta Furniture buys 2 at ₹10,000 + 18% (₹23,600) and
// pays ₹10,000 by UPI; Shree Steel bills 3 at ₹6,500 + 18% (₹23,010) and is paid ₹10,000 by bank.
test.describe.serial('ERP accounts', () => {
  let context;
  let page;
  let token;
  let saleNumber;
  const owner = { email: 'owner@books.test', name: 'Kavita Rathore' };
  const admin = { email: 'admin@books.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];
  const indiaToday = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  const today = indiaToday();
  const month = today.slice(0, 7);

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@books.test`;
      admin.email = 'admin-again@books.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    ({ token } = await signIn(context, owner));
    const companyId = (await api(context, token, 'GET', '/auth/me')).organization.id;
    await api(context, token, 'PATCH', '/organization', { gstin: '08AAACR5055K1Z7', address: 'Station Road, Jaipur' });

    const adminContext = await browser.newContext();
    const adminSession = await signIn(adminContext, admin);
    const { secret } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/setup');
    const { backupCodes } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/enable', { code: totp.codeAt(totp.base32Decode(secret.replace(/\s/g, '')), Date.now()) });
    await api(adminContext, adminSession.token, 'POST', '/platform/unlock', { code: backupCodes[0] });
    await api(adminContext, adminSession.token, 'POST', `/platform/companies/${companyId}/actions`, { action: 'early', product: 'erp', on: true });
    await adminContext.close();
    await api(context, token, 'POST', '/suite/erp/on');

    const almirahId = (await api(context, token, 'POST', '/products', { name: 'Steel almirah', unit: 'pcs', pricePaise: 1000000, gstRatePct: 18, hsnSac: '9403' })).id;
    await api(context, token, 'POST', '/erp/stock/opening', { productId: almirahId, quantity: 5, unitCostPaise: 600000 });
    const guptaId = (await api(context, token, 'POST', '/contacts', { name: 'Gupta Furniture', phone: '9829011111', gstin: '08AAAPG1234C1Z2', city: 'Jaipur' })).id;
    const sale = await api(context, token, 'POST', '/erp/counter', { customer: { contactId: guptaId }, items: [{ productId: almirahId, quantity: 2 }], payment: { method: 'upi', amountPaise: 1000000, reference: 'UPI-1' } });
    saleNumber = sale.invoice.number;
    const shreeId = (await api(context, token, 'POST', '/erp/suppliers', { name: 'Shree Steel', gstin: '08ABCDE1234F1Z5' })).id;
    await api(context, token, 'POST', '/erp/purchase-bills', { supplierId: shreeId, supplierInvoiceNo: 'SS-9', billDate: today, receiveGoods: true, items: [{ productId: almirahId, quantity: 3, unitPricePaise: 650000 }] });
    await api(context, token, 'POST', '/erp/supplier-payments', { supplierId: shreeId, amountPaise: 1000000, mode: 'bank' });

    page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
  });
  test.afterEach(() => {
    const errors = pageErrors.splice(0);
    expect(errors, 'script errors on the page').toEqual([]);
  });
  test.afterAll(async () => {
    await context?.close();
  });

  // A ledger typed into a voucher line and picked from the suggestions.
  async function pickLedger(row, name) {
    await row.locator('[data-f="ledger"]').fill(name);
    await row.locator('.ee-suggest [data-ledger-pick]').filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) }).click();
    await expect(row.locator('[data-f="ledger"]')).toHaveValue(name);
  }

  test('the day book: the documents posted themselves; a receipt typed in, balanced', async () => {
    await page.goto(at('erp-vouchers.html'));
    const table = page.locator('#dvTable');
    await expect(table).toContainText(saleNumber);
    await expect(table).toContainText('Shree Steel');
    await expect(page.locator('#dvSum')).toContainText('4 vouchers'); // sale, receipt, purchase, payment

    // A document's voucher: its lines, and it says where it came from.
    await table.locator('tr[data-open]', { hasText: 'Purchase' }).click();
    const win = page.locator('#bkVoucherWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#bkVwFacts')).toContainText('From a document');
    await expect(win.locator('#bkVwBody')).toContainText('Input CGST');
    await expect(win.locator('#bkVwBody')).toContainText('purchase bill');
    await expect(win.locator('[data-bk-cancel]')).toHaveCount(0); // a document's voucher goes with its document
    await win.locator('[data-close]').first().click();

    // Capital into the bank: a receipt, Bank Dr and Capital Cr.
    await page.locator('#dvAdd').click();
    const form = page.locator('#dvModal');
    await expect(form).toHaveClass(/open/);
    await form.locator('[data-dv-type="receipt"]').click();
    await expect(form.locator('#dvTypeHint')).toContainText('Money received');
    const rows = form.locator('#dvLines tr.buy-line');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator('[data-f="ledger"]')).toHaveValue('Cash');
    await pickLedger(rows.nth(0), 'Bank');
    await pickLedger(rows.nth(1), 'Capital');
    await rows.nth(0).locator('[data-f="amount"]').fill('50000');
    await expect(rows.nth(1).locator('[data-f="amount"]')).toHaveValue('50000'); // the other line follows
    await expect(form.locator('[data-balance]')).toHaveText('Balanced: Dr ₹50,000.00 = Cr ₹50,000.00');
    // Unbalanced, it says by how much and does not save.
    await rows.nth(1).locator('[data-f="amount"]').fill('49000');
    await expect(form.locator('[data-balance]')).toHaveClass(/is-off/);
    await form.locator('#dvSave').click();
    await expect(form.locator('#dvError')).toContainText('differ by ₹1,000.00');
    await rows.nth(1).locator('[data-f="amount"]').fill('50000');
    await form.locator('#dvNarration').fill('Capital brought in');
    await form.locator('#dvSave').click();
    await expect(form).not.toHaveClass(/open/);
    await expect(page.locator('#toast-stack')).toContainText(/Voucher RV\/\d\d-\d\d\/0001 saved/);
    await expect(table.locator('tr[data-open]', { hasText: 'Capital brought in' })).toContainText('₹50,000.00');
  });

  test('an expense with GST: rent from the bank, the input GST kept', async () => {
    await page.locator('#dvExpense').click();
    const form = page.locator('#dxModal');
    await expect(form).toHaveClass(/open/);
    await form.locator('#dxLedger').selectOption({ label: 'Rent' });
    await form.locator('#dxFrom').selectOption({ label: 'Bank' });
    await form.locator('#dxAmount').fill('10000');
    await form.locator('#dxRate').selectOption('18');
    await expect(form.locator('#dxTotal')).toHaveText('₹10,000.00 + CGST and SGST ₹1,800.00 = ₹11,800.00');
    await form.locator('#dxRef').fill('RENT-12');
    await form.locator('#dxNarration').fill('Shop rent');
    await form.locator('#dxSave').click();
    await expect(form).not.toHaveClass(/open/);
    await expect(page.locator('#toast-stack')).toContainText(/Expense saved: voucher PV\/\d\d-\d\d\/0001, ₹11,800\.00/);
    await page.locator('#dvTable tr[data-open]', { hasText: 'Shop rent' }).click();
    const win = page.locator('#bkVoucherWin');
    await expect(win.locator('#bkVwFacts')).toContainText('Entered by hand');
    await expect(win.locator('#bkVwBody')).toContainText('Input SGST');
    await expect(win.locator('[data-bk-cancel]')).toBeVisible();
    await win.locator('[data-close]').first().click();
  });

  test('ledgers: the bank book runs its balance; a new bank account with its opening balance', async () => {
    await page.goto(at('erp-ledgers.html'));
    await expect(page.locator('#lgTable')).toContainText('Sundry Debtors');
    await expect(page.locator('#lgTable tr[data-open]', { hasText: 'Gupta Furniture' })).toContainText('₹13,600.00 Dr');
    await page.locator('#lgBank').click();
    const win = page.locator('#lgWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#lgWinTitle')).toHaveText('Bank');
    await expect(win.locator('#lgWinBody')).toContainText('Capital brought in');
    // ₹10,000 UPI + ₹50,000 capital − ₹10,000 to Shree Steel − ₹11,800 rent
    await expect(win.locator('#lgWinFacts')).toContainText('Closing balance: ₹38,200.00 Dr');
    await win.locator('[data-close]').first().click();

    await page.locator('#lgAdd').click();
    const form = page.locator('#lgModal');
    await form.locator('#lgName').fill('HDFC Bank');
    await form.locator('#lgGroupPick').selectOption('bank_accounts');
    await expect(form.locator('#lgBankBox')).toBeVisible();
    await form.locator('#lgOpening').fill('25000');
    await form.locator('#lgBankName').fill('HDFC Bank, MI Road');
    await form.locator('#lgAccount').fill('50100012345678');
    await form.locator('#lgIfsc').fill('hdfc0000123');
    await form.locator('#lgSave').click();
    await expect(form).not.toHaveClass(/open/);
    await expect(page.locator('#toast-stack')).toContainText('Ledger HDFC Bank added.');
    await expect(page.locator('#lgTable tr[data-open]', { hasText: 'HDFC Bank' })).toContainText('₹25,000.00 Dr');
  });

  test('the trial balance agrees, profit & loss counts the stock, the balance sheet balances', async () => {
    await page.goto(at('erp-statements.html'));
    const body = page.locator('#fsBody');
    await expect(body).toContainText('The debits and credits agree.');
    await expect(body).toContainText('Difference in opening balances'); // the bank's opening alone
    await page.locator('[data-fs-tab="pl"]').click();
    await expect(page.locator('#fsFromWrap')).toBeVisible();
    // ₹20,000 sales + ₹37,500 closing stock − ₹30,000 brought in − ₹19,500 purchases; less ₹10,000 rent
    await expect(body.locator('tr', { hasText: 'Gross profit' })).toContainText('₹8,000.00');
    await expect(body.locator('tr', { hasText: 'Net loss' })).toContainText('₹2,000.00');
    await page.locator('[data-fs-tab="bs"]').click();
    await expect(body).toContainText('Both sides agree.');
    await expect(body.locator('.bk-sheet__side')).toHaveCount(2);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#fsCsv').click()]);
    expect(download.suggestedFilename()).toBe(`balance-sheet-${today}.csv`);
  });

  test('outstanding by bill: what customers owe, what is owed to suppliers', async () => {
    await page.goto(at('erp-outstanding.html'));
    const body = page.locator('#osBody');
    await expect(body.locator('.stat-card').first()).toContainText('₹13,600.00');
    await body.locator('tr[data-party]', { hasText: 'Gupta Furniture' }).click();
    const win = page.locator('#osWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#osWinBody')).toContainText(saleNumber);
    await expect(win.locator('#osWinBody a', { hasText: 'Open the ledger' })).toHaveAttribute('href', /erp-ledgers\.html\?ledger=/);
    await win.locator('[data-close]').first().click();
    await page.locator('[data-os-tab="supplier"]').click();
    await expect(body.locator('tr[data-party]', { hasText: 'Shree Steel' })).toContainText('₹13,010.00');
  });

  test('GST returns: GSTR-1 tables with their spreadsheets, GSTR-3B, the ITC register', async () => {
    await page.goto(at('erp-gst.html'));
    const body = page.locator('#gsBody');
    await expect(page.locator('#gsMonth')).toHaveValue(month);
    await expect(body.locator('.bk-gst-table', { hasText: 'B2B invoices' })).toContainText('08AAAPG1234C1Z2');
    await expect(body).toContainText(saleNumber);
    const [b2b] = await Promise.all([page.waitForEvent('download'), body.locator('[data-gst-csv="b2b"]').click()]);
    expect(b2b.suggestedFilename()).toBe(`gstr1-b2b-${month}.csv`);
    await page.locator('[data-gs-tab="gstr3b"]').click();
    await expect(body.locator('.stat-card', { hasText: 'Input tax credit' })).toContainText('₹5,310.00'); // ₹3,510 on the bill + ₹1,800 on the rent
    await page.locator('[data-gs-tab="itc"]').click();
    await expect(body.locator('tbody tr', { hasText: 'SS-9' })).toContainText('Shree Steel');
    await expect(body.locator('tbody tr', { hasText: 'RENT-12' })).toContainText('Expense');
  });

  test('bank reconciliation: the statement from a CSV, matched; bank charges become a voucher', async () => {
    const d = `${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(0, 4)}`;
    const csv = [
      'Statement of account,,,,,',
      'Account No,XXXXXX1234,,,,',
      'Txn Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance',
      `${d},UPI GUPTA FURNITURE,UPI-1,,"10,000.00","10,000.00"`,
      `${d},NEFT CAPITAL,UTR555,,"50,000.00","60,000.00"`,
      `${d},RENT PAID,CHQ 000111,"11,800.00",,"48,200.00"`,
      `${d},SMS CHARGES,,25.00,,"48,175.00"`,
    ].join('\r\n');
    await page.goto(at('erp-bank.html'));
    await page.locator('#brLedger').selectOption({ label: 'Bank' });
    await expect(page.locator('#brLines')).toContainText('No statement brought in yet');
    await page.locator('#brImport').click();
    const form = page.locator('#brModal');
    await form.locator('#brFile').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(form.locator('#brMap')).toBeVisible();
    await expect(form.locator('#brColOut')).toHaveValue('3');
    await expect(form.locator('#brColIn')).toHaveValue('4');
    await expect(form.locator('#brPreviewNote')).toContainText('4 lines found');
    await expect(form.locator('#brPreview')).toContainText('NEFT CAPITAL');
    await form.locator('#brSave').click();
    await expect(form).not.toHaveClass(/open/);
    await expect(page.locator('#toast-stack')).toContainText('4 lines brought in (0 were already in); 3 matched with your books.');
    // Not matched yet: only the bank charges.
    const lines = page.locator('#brLines tr[data-line]');
    await expect(lines).toHaveCount(1);
    await lines.first().click();
    const win = page.locator('#brWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#brWinBody')).toContainText('No entry in the books with this amount');
    await expect(win.locator('#brVoucherLedger option:checked')).toHaveText('Bank Charges');
    await win.locator('#brVoucherForm button[type="submit"]').click();
    await expect(page.locator('#toast-stack')).toContainText('Voucher made and matched.');
    await expect(win.locator('#brWinBody')).toContainText(/Matched with voucher PV\//);
    await win.locator('[data-close]').first().click();
    const summary = page.locator('#brSummary');
    await expect(summary.locator('.stat-card', { hasText: 'Balance as per books' })).toContainText('₹38,175.00 Dr');
    await expect(summary.locator('.stat-card', { hasText: 'Cheques not presented' })).toContainText('₹10,000.00');
    const statement = summary.locator('.bk-agree');
    await expect(statement).toContainText("Statement's last balance: ₹48,175.00");
    await expect(statement).toContainText('Agrees with the books.');
    await expect(statement).not.toHaveClass(/is-warn/);
    // Still to leave the bank: the ₹10,000 paid to Shree Steel.
    await expect(page.locator('#brBook tr[data-voucher]')).toHaveCount(1);
    await expect(page.locator('#brBook tr[data-voucher]')).toContainText('₹10,000.00');
  });

  test('Tally: ERP\'s books are a third part of the export', async () => {
    await page.goto(at('Settings.html?tab=billing'));
    const books = page.locator('#tallyBooks');
    await expect(books).toBeVisible();
    await expect(page.locator('#tallyBooksSummary')).toContainText('ERP vouchers');
    const [download] = await Promise.all([page.waitForEvent('download'), books.locator('[data-tally="books-vouchers"]').click()]);
    expect(download.suggestedFilename()).toMatch(/^tally-books-vouchers-\d{4}-\d\d-\d\d-to-\d{4}-\d\d-\d\d\.xml$/);
  });

  test('on a phone the voucher form and the balance sheet fit the screen', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    const fits = async () => {
      const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
      expect(widths.page).toBeLessThanOrEqual(widths.view + 1);
    };
    await page.goto(at('erp-vouchers.html?new=journal'));
    const form = page.locator('#dvModal');
    await expect(form).toHaveClass(/open/);
    await expect(form.locator('#dvLines tr.buy-line')).toHaveCount(2);
    await fits();
    await page.goto(at('erp-statements.html'));
    await page.locator('[data-fs-tab="bs"]').click();
    await expect(page.locator('#fsBody .bk-sheet__side')).toHaveCount(2);
    await fits();
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
