const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// agreem360 ERP → Purchase in a browser (D158; docs/ERP.md section 5): a supplier added with its state
// from the GSTIN, a purchase order priced at the usual buying rate and sent on WhatsApp, goods received
// in part against it, the bill made from the goods received, a payment from the bill's window, what is
// to pay by age, and the bill's form on a phone.
test.describe.serial('ERP purchase', () => {
  let context;
  let page;
  let token;
  let rodId;
  let supplierId;
  let orderId;
  let receiptId;
  const owner = { email: 'owner@purchase.test', name: 'Suresh Jain' };
  const admin = { email: 'admin@purchase.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@purchase.test`;
      admin.email = 'admin-again@purchase.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    // WhatsApp's own site is not opened in the tests: the link is enough.
    await context.route(/^https:\/\/wa\.me\//, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>WhatsApp</p>' }));
    ({ token } = await signIn(context, owner));
    const companyId = (await api(context, token, 'GET', '/auth/me')).organization.id;
    await api(context, token, 'PATCH', '/organization', { gstin: '08AAACR5055K1Z7' });
    rodId = (await api(context, token, 'POST', '/products', { name: 'Steel rod 12mm', unit: 'kg', pricePaise: 8000, gstRatePct: 18, hsnSac: '7214' })).id;

    const adminContext = await browser.newContext();
    const adminSession = await signIn(adminContext, admin);
    const { secret } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/setup');
    const { backupCodes } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/enable', { code: totp.codeAt(totp.base32Decode(secret.replace(/\s/g, '')), Date.now()) });
    await api(adminContext, adminSession.token, 'POST', '/platform/unlock', { code: backupCodes[0] });
    await api(adminContext, adminSession.token, 'POST', `/platform/companies/${companyId}/actions`, { action: 'early', product: 'erp', on: true });
    await adminContext.close();
    await api(context, token, 'POST', '/suite/erp/on');
    await api(context, token, 'PATCH', `/erp/stock/${rodId}`, { purchasePricePaise: 6000 });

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

  test('a supplier is added with its state from the GSTIN, and its window shows nothing to pay', async () => {
    await page.goto(at('erp-suppliers.html'));
    await expect(page.locator('#supTable')).toContainText('No suppliers yet');
    await page.locator('#supAdd').click();
    const form = page.locator('#supModal');
    await expect(form).toHaveClass(/open/);
    await form.locator('#supName').fill('Shree Steel Traders');
    await form.locator('#supPhone').fill('98765 43210');
    await form.locator('#supGstin').fill('08ABCDE1234F1Z5');
    await expect(form.locator('#supState')).toHaveValue('08');
    await form.locator('#supCredit').fill('30');
    await form.locator('#supSave').click();
    await expect(form).not.toHaveClass(/open/);
    const row = page.locator('#supTable tr[data-open]', { hasText: 'Shree Steel Traders' });
    await expect(row).toContainText('+919876543210');
    await expect(row).toContainText('30 days');
    supplierId = await row.getAttribute('data-open');
    await row.click();
    const win = page.locator('#supWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#supWinBody')).toContainText('Nothing to pay.');
    await expect(win.locator('#supWinBody')).toContainText('Rajasthan');
    // Edited from its window: the form comes in front, and the window comes back with the change.
    await win.locator('[data-edit]').click();
    await expect(win).not.toHaveClass(/open/);
    await expect(form).toHaveClass(/open/);
    await expect(form.locator('#supName')).toHaveValue('Shree Steel Traders');
    await form.locator('#supCredit').fill('45');
    await form.locator('#supSave').click();
    await expect(form).not.toHaveClass(/open/);
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#supWinBody')).toContainText('45 days');
  });

  test('a purchase order at the usual buying rate, with CGST + SGST; Save and send opens WhatsApp with the PDF link', async () => {
    await page.goto(at(`erp-purchase-orders.html?new=1&supplier=${supplierId}`));
    const form = page.locator('#poModal');
    await expect(form).toHaveClass(/open/);
    await expect(form.locator('#poSupplier')).toHaveValue('Shree Steel Traders');
    await expect(form.locator('#poSupplierHint')).toContainText('CGST + SGST');
    await form.locator('#poLines [data-pick]').fill('Steel');
    await form.locator('#poLines [data-suggest]').first().click();
    const line = form.locator('#poLines tr.buy-line').first();
    await expect(line.locator('[data-f="price"]')).toHaveValue('60');
    await line.locator('[data-f="quantity"]').fill('100');
    await expect(form.locator('#poLines [data-totals]')).toContainText('₹7,080.00');
    await expect(form.locator('#poLines [data-totals]')).toContainText('SGST');
    const popup = context.waitForEvent('page');
    await form.locator('#poSaveSend').click();
    const whatsapp = await popup;
    await whatsapp.waitForURL(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(decodeURIComponent(whatsapp.url())).toContain('/po/');
    await whatsapp.close();
    const win = page.locator('#poWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#poWinFacts')).toContainText('Sent');
    await expect(win.locator('#poWinBody')).toContainText('Steel rod 12mm');
    orderId = new URL(page.url()).searchParams.get('id') || (await api(context, token, 'GET', '/erp/purchase-orders?status=pending')).items[0].id;
  });

  test('goods come in part against the order; the rest stays on it', async () => {
    await page.goto(at(`erp-grn.html?order=${orderId}`));
    const form = page.locator('#grnModal');
    await expect(form).toHaveClass(/open/);
    const line = form.locator('#grnLines tr[data-line]');
    await expect(line).toContainText('Steel rod 12mm');
    await line.locator('[data-qty]').fill('40');
    await form.locator('#grnChallan').fill('DC-77');
    await form.locator('#grnSave').click();
    await expect(form).not.toHaveClass(/open/);
    const win = page.locator('#grnWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#grnWinFacts')).toContainText('₹2,400.00');
    await expect(page.locator('#grnTable tr[data-open]').first()).toContainText('Bill to come');
    receiptId = await page.locator('#grnTable tr[data-open]').first().getAttribute('data-open');
    const order = await api(context, token, 'GET', `/erp/purchase-orders/${orderId}`);
    expect(order).toMatchObject({ status: 'partly_received', receivedPct: 40 });
    expect((await api(context, token, 'GET', `/erp/stock/${rodId}`)).product).toMatchObject({ quantity: 40 });
  });

  test('the bill is made from the goods received, and a payment from its window settles part of it', async () => {
    await page.goto(at(`erp-bills.html?new=bill&receipt=${receiptId}`));
    const form = page.locator('#billModal');
    await expect(form).toHaveClass(/open/);
    await expect(form.locator('#billSupplier')).toHaveValue('Shree Steel Traders');
    await expect(form.locator('#billGoods')).toHaveValue('receipts');
    await expect(form.locator('#billReceipts input[type="checkbox"]')).toBeChecked();
    await expect(form.locator('#billLines tr.buy-line')).toHaveCount(1);
    await expect(form.locator('#billLines [data-totals]')).toContainText('₹2,832.00');
    await form.locator('#billNo').fill('SS/1001');
    await form.locator('#billSave').click();
    await expect(form).not.toHaveClass(/open/);
    const win = page.locator('#billWin');
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#billWinFacts')).toContainText('Unpaid');
    await win.locator('[data-pay]').click();
    const pay = page.locator('#payModal');
    await expect(pay).toHaveClass(/open/);
    await expect(pay.locator('#payBills input[type="checkbox"]')).toBeChecked();
    await expect(pay.locator('#payAmount')).toHaveValue('2832');
    await pay.locator('#payAmount').fill('1000');
    await pay.locator('#payMode').selectOption('upi');
    await pay.locator('#payRef').fill('UTR555');
    await pay.locator('#paySave').click();
    await expect(pay).not.toHaveClass(/open/);
    await expect(win).toHaveClass(/open/);
    await expect(win.locator('#billWinFacts')).toContainText('Part paid');
    await expect(win.locator('#billWinBody')).toContainText('₹1,832.00');

    await page.locator('#billWin [data-close]').click();
    await page.locator('[data-bl-tab="payables"]').click();
    await expect(page.locator('#blTable')).toContainText('Shree Steel Traders');
    await expect(page.locator('#blTable')).toContainText('₹1,832.00');
    await page.locator('[data-bl-tab="payments"]').click();
    await expect(page.locator('#blTable')).toContainText('UTR555');
  });

  test('on a phone the bill form\'s lines stack and nothing scrolls sideways', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(at(`erp-bills.html?new=bill&supplier=${supplierId}`));
    const form = page.locator('#billModal');
    await expect(form).toHaveClass(/open/);
    await form.locator('#billGoods').selectOption('none');
    await form.locator('#billLines [data-free]').click();
    await form.locator('#billLines [data-f="name"]').fill('Freight');
    await form.locator('#billLines [data-f="price"]').fill('500');
    await expect(form.locator('#billLines [data-totals]')).toContainText('₹590.00');
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, modal: document.querySelector('#billModal .modal').scrollWidth, view: window.innerWidth }));
    expect(widths.page).toBeLessThanOrEqual(widths.view + 1);
    expect(widths.modal).toBeLessThanOrEqual(widths.view + 1);
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
