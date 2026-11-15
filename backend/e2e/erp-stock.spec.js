const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// agreem360 ERP's stock in a browser (D157; docs/ERP.md): Stock and a product's window, a stock entry,
// godowns and moving stock, the stock ledger with undo and its spreadsheet, the reports, barcode
// labels, and Stock on a phone.
test.describe.serial('ERP stock', () => {
  let context;
  let page;
  let token;
  let yarnId;
  const owner = { email: 'owner@stock.test', name: 'Harish Bansal' };
  const admin = { email: 'admin@stock.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@stock.test`;
      admin.email = 'admin-again@stock.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    ({ token } = await signIn(context, owner));
    const companyId = (await api(context, token, 'GET', '/auth/me')).organization.id;
    yarnId = (await api(context, token, 'POST', '/products', { name: 'Cotton yarn 40s', unit: 'kg', pricePaise: 30000, gstRatePct: 18, stockQty: 40 })).id;
    await api(context, token, 'POST', '/products', { name: 'Packing boxes', unit: 'pcs', pricePaise: 1500 });

    const adminContext = await browser.newContext();
    const adminSession = await signIn(adminContext, admin);
    const { secret } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/setup');
    const { backupCodes } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/enable', { code: totp.codeAt(totp.base32Decode(secret.replace(/\s/g, '')), Date.now()) });
    await api(adminContext, adminSession.token, 'POST', '/platform/unlock', { code: backupCodes[0] });
    await api(adminContext, adminSession.token, 'POST', `/platform/companies/${companyId}/actions`, { action: 'early', product: 'erp', on: true });
    await adminContext.close();
    await api(context, token, 'POST', '/suite/erp/on');
    await api(context, token, 'PATCH', `/erp/stock/${yarnId}`, { purchasePricePaise: 20000 });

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

  test('Stock lists each product with its stock, and a stock entry from its window adds to it', async () => {
    await page.goto(at('erp-stock.html'));
    const row = page.locator('#stockTable tr[data-product]', { hasText: 'Cotton yarn 40s' });
    await expect(row).toContainText('40');
    await row.click();
    const item = page.locator('#itemModal');
    await expect(item).toHaveClass(/open/);
    await expect(item.locator('#itemStock')).toContainText('Main godown');
    await item.locator('[data-item-entry="in"]').click();
    const entry = page.locator('#erpEntry');
    await expect(entry).toHaveClass(/open/);
    await expect(entry.locator('#eePicked')).toContainText('40 kg in stock');
    await entry.locator('#eeQty').fill('10');
    await entry.locator('#eeCost').fill('250');
    await entry.locator('#eeSave').click();
    await expect(entry).not.toHaveClass(/open/);
    await expect(item.locator('#itemFacts')).toContainText('50 kg');
    await expect(item.locator('#itemHistory')).toContainText('Stock in');
    await page.keyboard.press('Escape');
    await expect(row).toContainText('50');
  });

  test('a new godown, stock moved into it, and Stock filtered by it', async () => {
    await page.goto(at('erp-godowns.html'));
    await page.locator('#gdAdd').click();
    await page.locator('#gdName').fill('Shop');
    await page.locator('#gdForm button[type="submit"]').click();
    await expect(page.locator('#gdList')).toContainText('Shop');

    await page.goto(at('erp-moves.html'));
    await page.locator('#mvEntry').click();
    const entry = page.locator('#erpEntry');
    await entry.locator('[data-ee-type="transfer"]').click();
    await entry.locator('#eeProduct').fill('Cotton');
    await entry.locator('[data-ee-pick]').first().click();
    await entry.locator('#eeTo').selectOption({ label: 'Shop' });
    await entry.locator('#eeQty').fill('15');
    await entry.locator('#eeSave').click();
    await expect(entry).not.toHaveClass(/open/);
    await expect(page.locator('#mvTable')).toContainText('Moved in');

    await page.goto(at('erp-stock.html'));
    await page.locator('#stockGodown').selectOption({ label: 'Shop' });
    await expect(page.locator('#stockTable tr[data-product]', { hasText: 'Cotton yarn 40s' })).toContainText('15');
  });

  test('the stock ledger undoes an entry, and gives its lines as a spreadsheet', async () => {
    await page.goto(at('erp-moves.html'));
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#mvTable tr', { hasText: 'Moved in' }).first().locator('[data-undo]').click();
    await expect(page.locator('#mvTable')).toContainText('Undone');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#mvCsv').click()]);
    expect(download.suggestedFilename()).toMatch(/^stock-ledger-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  test('the reports: what the stock is worth, and what to reorder', async () => {
    await api(context, token, 'PATCH', `/erp/stock/${yarnId}`, { reorderLevel: 60, reorderQty: 100 });
    await page.goto(at('erp-reports.html'));
    await expect(page.locator('#repBody')).toContainText('Main godown');
    await page.locator('[data-rep-tab="low"]').click();
    await expect(page.locator('#repBody')).toContainText('Cotton yarn 40s');
    await expect(page.locator('#repBody')).toContainText('100 kg');
    await page.locator('[data-rep-tab="ageing"]').click();
    await expect(page.locator('#repBody')).toContainText('Up to 30 days');
  });

  test('barcode labels for the ticked products, with a barcode made for one that had none', async () => {
    await page.goto(at('erp-stock.html?status=all'));
    await page.locator('#stockStatus').selectOption('all');
    await page.locator('#stockTable tr', { hasText: 'Packing boxes' }).locator('[data-pick]').check();
    await page.locator('#stockTable tr', { hasText: 'Cotton yarn 40s' }).locator('[data-pick]').check();
    await page.locator('#stockLabels').click();
    await expect(page).toHaveURL(/erp-labels\.html\?ids=/);
    await expect(page.locator('#lbMissing')).toBeVisible();
    await page.locator('#lbGive').click();
    await expect(page.locator('#lbMissing')).toBeHidden();
    await expect(page.locator('#lbSheet .erp-label')).toHaveCount(2);
    await expect(page.locator('#lbSheet .erp-label svg')).toHaveCount(2);
    await expect(page.locator('#lbSheet')).toContainText('₹354'); // 300 + 18% GST
  });

  test('Stock on a phone fits the screen', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(at('erp-stock.html'));
    await expect(page.locator('#stockTable tr[data-product]').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
