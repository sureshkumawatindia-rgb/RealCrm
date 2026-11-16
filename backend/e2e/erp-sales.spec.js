const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// agreem360 ERP → Sales in a browser (D159; docs/ERP.md section 6): a price list with a customer on
// it, a counter bill (scanned, paid in cash with the change, its tax invoice), a counter bill at the
// customer's rates, a delivery challan with goods back and the rest invoiced, a sales return with the
// goods back into stock, the quotation editor using the customer's list, and the counter on a phone.
test.describe.serial('ERP sales', () => {
  let context;
  let page;
  let token;
  let bulbId;
  let contactId;
  let counterInvoice;
  const owner = { email: 'owner@sales.test', name: 'Vikram Rathore' };
  const admin = { email: 'admin@sales.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];
  const stockOf = async () => (await api(context, token, 'GET', `/erp/stock/${bulbId}`)).product.quantity;

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@sales.test`;
      admin.email = 'admin-again@sales.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    ({ token } = await signIn(context, owner));
    const companyId = (await api(context, token, 'GET', '/auth/me')).organization.id;
    await api(context, token, 'PATCH', '/organization', { gstin: '08AAACR5055K1Z7', address: 'MI Road, Jaipur' });
    bulbId = (await api(context, token, 'POST', '/products', { name: 'LED bulb 9W', unit: 'pcs', pricePaise: 5000, gstRatePct: 18, hsnSac: '8539' })).id;
    contactId = (await api(context, token, 'POST', '/contacts', { name: 'Rajesh Mehta', company: 'Mehta Electric Stores', phone: '9829012345', city: 'Jaipur' })).id;

    const adminContext = await browser.newContext();
    const adminSession = await signIn(adminContext, admin);
    const { secret } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/setup');
    const { backupCodes } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/enable', { code: totp.codeAt(totp.base32Decode(secret.replace(/\s/g, '')), Date.now()) });
    await api(adminContext, adminSession.token, 'POST', '/platform/unlock', { code: backupCodes[0] });
    await api(adminContext, adminSession.token, 'POST', `/platform/companies/${companyId}/actions`, { action: 'early', product: 'erp', on: true });
    await adminContext.close();
    await api(context, token, 'POST', '/suite/erp/on');
    await api(context, token, 'PATCH', `/erp/stock/${bulbId}`, { barcode: 'BULB9W', units: [{ name: 'box', factor: 10 }] });
    await api(context, token, 'POST', '/erp/stock/opening', { productId: bulbId, quantity: 100, unitCostPaise: 3000 });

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

  test('price lists: a dealer list at 10% off, the counter\'s list, a customer on the dealer list', async () => {
    await page.goto(at('erp-price-lists.html'));
    await expect(page.locator('#plTable')).toContainText('No price lists yet');
    await page.locator('#plAdd').click();
    await page.locator('#plName').fill('Retail');
    await expect(page.locator('#plDefault')).toBeChecked(); // the first list is the counter's
    await page.locator('#plSave').click();
    await expect(page.locator('#plWin')).toHaveClass(/open/);
    await page.locator('#plWin [data-close]').click();
    await page.locator('#plAdd').click();
    await page.locator('#plName').fill('Dealer');
    await page.locator('#plDiscount').fill('10');
    await expect(page.locator('#plDefault')).not.toBeChecked();
    await page.locator('#plSave').click();
    const win = page.locator('#plWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#plWinFacts')).toContainText('10% off the selling price');
    await win.locator('#plCustomer').fill('Mehta');
    await win.locator('#plCustomerList [data-suggest]').first().click();
    await expect(win.locator('#plWinBody')).toContainText('Mehta Electric Stores');
    await win.locator('[data-close]').click();
    await expect(page.locator('#plTable tr[data-open]', { hasText: 'Dealer' })).toContainText('1');
    await expect(page.locator('#plTable tr[data-open]', { hasText: 'Retail' })).toContainText("Counter's list");
  });

  test('a counter bill: scanned, paid in cash, the change to give back, its tax invoice', async () => {
    await page.goto(at('erp-counter.html'));
    await expect(page.locator('#ctNoGst')).toBeHidden();
    const scan = page.locator('#ctLines [data-pick]');
    await scan.fill('BULB9W');
    await scan.press('Enter');
    await expect(page.locator('#ctLines tr.buy-line')).toHaveCount(1);
    await scan.fill('BULB9W');
    await scan.press('Enter'); // scanned again: one more
    const line = page.locator('#ctLines tr.buy-line').first();
    await expect(line.locator('[data-f="quantity"]')).toHaveValue('2');
    await expect(line.locator('[data-f="price"]')).toHaveValue('59'); // ₹50 + 18% GST, on the counter's list
    await expect(page.locator('#ctTotal')).toHaveText('₹118.00');
    await page.locator('#ctReceived').fill('200');
    await expect(page.locator('#ctChange')).toContainText('₹82.00');
    await page.locator('#ctSave').click();
    const done = page.locator('#ctDone');
    await expect(done).toHaveClass(/open/);
    await expect(done.locator('#ctDoneTitle')).toContainText('INV/');
    await expect(done.locator('#ctDoneBody')).toContainText('₹82.00');
    counterInvoice = (await done.locator('#ctDoneTitle').textContent()).match(/INV\/\S+/)[0];
    await done.locator('#ctNext').click();
    await expect(done).not.toHaveClass(/open/);
    await expect(page.locator('#ctLines tr.buy-line')).toHaveCount(0);
    await expect(page.locator('#ctRecent')).toContainText(counterInvoice);
    expect(await stockOf()).toBe(98);
  });

  test('a counter bill for a customer on the dealer list takes its rates, and may stay on credit', async () => {
    await page.goto(at('erp-counter.html'));
    await page.locator('#ctCustomer').fill('Mehta');
    await page.locator('#ctCustomerList [data-suggest]').first().click();
    await expect(page.locator('#ctCustomerHint')).toContainText('on Dealer');
    await expect(page.locator('#ctList option:checked')).toHaveText('Dealer');
    await page.locator('#ctLines [data-pick]').fill('LED');
    await page.locator('#ctLines [data-suggest]').first().click();
    const line = page.locator('#ctLines tr.buy-line').first();
    await expect(line.locator('[data-f="price"]')).toHaveValue('53.1'); // ₹45 + 18%
    await line.locator('[data-f="unit"]').selectOption('box');
    await expect(line.locator('[data-f="price"]')).toHaveValue('531');
    await page.locator('[data-mode="credit"]').click();
    await expect(page.locator('#ctChange')).toContainText('stays due');
    await page.locator('#ctSave').click();
    await expect(page.locator('#ctDone #ctDoneBody')).toContainText('Still due');
    await page.locator('#ctNext').click();
    expect(await stockOf()).toBe(88);
  });

  test('a delivery challan: goods out, part back into stock, the rest invoiced', async () => {
    await page.goto(at('erp-challans.html'));
    await page.locator('#dcAdd').click();
    const form = page.locator('#dcModal');
    await form.locator('#dcCustomer').fill('Mehta');
    await form.locator('#dcCustomerList [data-suggest]').first().click();
    await expect(form.locator('#dcName')).toHaveValue('Mehta Electric Stores');
    await form.locator('#dcLines [data-pick]').fill('LED');
    await form.locator('#dcLines [data-suggest]').first().click();
    await form.locator('#dcLines [data-f="quantity"]').fill('30');
    await expect(form.locator('#dcValue')).toContainText('₹1,350.00'); // 30 × ₹45 on the dealer list
    await form.locator('#dcTransporter').fill('Shree Logistics');
    await form.locator('#dcSave').click();
    const win = page.locator('#dcWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#dcWinTitle')).toContainText('DC/');
    expect(await stockOf()).toBe(58);
    await win.locator('[data-back]').click();
    await win.locator('[data-back-qty]').fill('10');
    await win.locator('#dcBackForm button[type="submit"]').click();
    await expect(win.locator('#dcWinFacts')).toContainText('Part back');
    expect(await stockOf()).toBe(68);
    page.once('dialog', (dialog) => dialog.accept());
    await win.locator('[data-invoice]').click();
    await expect(win.locator('#dcWinFacts')).toContainText('Invoiced');
    await expect(win.locator('#dcWinBody')).toContainText('INV/');
    expect(await stockOf()).toBe(68); // the goods left on the challan
  });

  test('a sales return: the credit note, and the goods back into stock', async () => {
    await page.goto(at('erp-returns.html'));
    await page.locator('#srAdd').click();
    const form = page.locator('#srModal');
    await form.locator('#srFind').fill(counterInvoice);
    await form.locator('#srFindList [data-suggest]').first().click();
    await expect(form.locator('#srInvoice')).toContainText('LED bulb 9W');
    await form.locator('#srInvoice [data-qty]').fill('1');
    await expect(form.locator('#srRestock')).toBeChecked();
    await form.locator('#srReason').fill('Not working');
    await form.locator('#srSave').click();
    const win = page.locator('#srWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#srWinFacts')).toContainText('CN/');
    await expect(page.locator('#srTable')).toContainText('Back in stock');
    expect(await stockOf()).toBe(69);
  });

  test('the quotation editor tells the customer\'s list', async () => {
    await page.goto(at(`Quotations.html?new=1&contactId=${contactId}`));
    await expect(page.locator('#toast-stack')).toContainText('Dealer price list');
  });

  test('on a phone the counter fits the screen', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(at('erp-counter.html'));
    await page.locator('#ctLines [data-pick]').fill('BULB9W');
    await page.locator('#ctLines [data-pick]').press('Enter');
    await expect(page.locator('#ctLines tr.buy-line')).toHaveCount(1);
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
    expect(widths.page).toBeLessThanOrEqual(widths.view + 1);
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
