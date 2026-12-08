const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// agreem360 ERP → Manufacturing in a browser (D162; docs/ERP.md section 8): a bill of materials typed in
// (its raw material, scrap and labour, with the cost per unit as it is typed), production planned from
// it (what it needs against the stock), raw material issued in part, the order finished with what was
// really used (the rest issued as it finishes), the scrap and labour — its cost per unit — the stock
// ledger, the order undone, and the forms on a phone.
//
// The story: steel sheet 100 kg at ₹80, hinges 50 at ₹15, locks 10 at ₹120; an almirah takes 20 kg of
// steel, 4 hinges and a lock, leaves 1 kg of scrap (₹30 a kg) and ₹300 of labour: ₹2,050 at today's
// costs. 5 are made with 98 kg of steel and 4 kg of scrap: ₹10,120, ₹2,024 each.
test.describe.serial('ERP manufacturing', () => {
  let context;
  let page;
  let token;
  const ids = {};
  const owner = { email: 'owner@make.test', name: 'Kavita Rathore' };
  const admin = { email: 'admin@make.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];
  const toast = () => page.locator('#toast-stack');
  const stockOf = async (id) => (await api(context, token, 'GET', `/erp/stock/${id}`)).product;

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@make.test`;
      admin.email = 'admin-again@make.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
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

    const product = async (body) => (await api(context, token, 'POST', '/products', body)).id;
    ids.almirah = await product({ name: 'Steel almirah', unit: 'pcs', pricePaise: 1200000, gstRatePct: 18 });
    ids.steel = await product({ name: 'Steel sheet', unit: 'kg' });
    ids.hinge = await product({ name: 'Hinge', unit: 'pcs' });
    ids.lock = await product({ name: 'Lock', unit: 'pcs' });
    ids.scrap = await product({ name: 'Steel scrap', unit: 'kg' });
    await api(context, token, 'POST', '/erp/stock/opening', { productId: ids.steel, quantity: 100, unitCostPaise: 8000 });
    await api(context, token, 'POST', '/erp/stock/opening', { productId: ids.hinge, quantity: 50, unitCostPaise: 1500 });
    await api(context, token, 'POST', '/erp/stock/opening', { productId: ids.lock, quantity: 10, unitCostPaise: 12000 });
    await api(context, token, 'PATCH', `/erp/stock/${ids.scrap}`, { purchasePricePaise: 3000 });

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

  // A product typed into a picker and chosen from its suggestions.
  async function pick(input, list, typed, name) {
    await page.locator(input).fill(typed);
    await page.locator(`${list} [data-suggest]`).filter({ hasText: name }).first().click();
  }

  test('a bill of materials: raw material, scrap and labour, with the cost per unit as it is typed', async () => {
    await page.goto(at('erp-bom.html'));
    await expect(page.locator('#bmTable')).toContainText('No bill of materials yet');
    await page.locator('#bmAdd').click();
    const form = page.locator('#bmModal');
    await expect(form).toHaveClass(/open/);
    await pick('#bmProduct', '#bmProductList', 'almirah', 'Steel almirah');
    await expect(page.locator('#bmProduct')).toHaveValue('Steel almirah');
    await expect(page.locator('#bmOutputUnit')).toHaveText('pcs');
    await page.locator('#bmName').fill('Standard');
    await pick('#bmPick', '#bmPickList', 'Steel sheet', 'Steel sheet');
    await page.locator('#bmLines tr[data-line="0"] [data-qty]').fill('20');
    await pick('#bmPick', '#bmPickList', 'Hinge', 'Hinge');
    await page.locator('#bmLines tr[data-line="1"] [data-qty]').fill('4');
    await pick('#bmPick', '#bmPickList', 'Lock', 'Lock');
    await page.locator('#bmLines tr[data-line="2"] [data-qty]').fill('1');
    await expect(page.locator('#bmLines tr[data-line="0"] [data-cost]')).toHaveText('₹1,600.00');
    await page.locator('#bmScrapBox summary').click();
    await pick('#bmScrapPick', '#bmScrapPickList', 'scrap', 'Steel scrap');
    await page.locator('#bmScrapLines tr[data-scrap="0"] [data-qty]').fill('1');
    await page.locator('#bmCosts [data-cost-add]').click();
    await page.locator('#bmCosts [data-cost-name]').fill('Labour');
    await page.locator('#bmCosts [data-cost-amount]').fill('300');
    await expect(page.locator('#bmCost')).toContainText('₹2,050.00');
    await page.locator('#bmSave').click();
    await expect(toast()).toContainText('Bill of materials for Steel almirah saved.');
    const win = page.locator('#bmWin');
    await expect(win).toHaveClass(/open/);
    await expect(page.locator('#bmWinTitle')).toHaveText('Steel almirah · Standard');
    await expect(page.locator('#bmWinFacts')).toContainText('₹2,050.00 a unit');
    await expect(page.locator('#bmWinFacts')).toContainText('Default');
    await expect(page.locator('#bmWinBody')).toContainText('Steel scrap');
    await expect(page.locator('#bmTable')).toContainText('₹2,050.00');
    ids.bom = (await api(context, token, 'GET', '/erp/boms')).items[0].id;
  });

  test('production planned from it: what it needs against the stock', async () => {
    await page.locator('#bmWinBody a', { hasText: 'Plan production' }).click();
    await expect(page.locator('#prModal')).toHaveClass(/open/);
    await expect(page.locator('#prProduct')).toHaveValue('Steel almirah');
    await expect(page.locator('#prBom option:checked')).toHaveText('Standard (default)');
    await page.locator('#prQty').fill('5');
    const steel = page.locator('#prNeeds tr', { hasText: 'Steel sheet' });
    await expect(steel).toContainText('100 kg');
    await expect(page.locator('#prNeeds tr', { hasText: 'Hinge' })).toContainText('20 pcs');
    await expect(page.locator('#prNeeds')).toContainText('About ₹2,050.00 a unit');
    await page.locator('#prSave').click();
    await expect(toast()).toContainText(/PRD\/\d{2}-\d{2}\/0001 planned\./);
    await expect(page.locator('#prWin')).toHaveClass(/open/);
    await expect(page.locator('#prWinTitle')).toHaveText(/PRD\/\d{2}-\d{2}\/0001 · Steel almirah/);
    await expect(page.locator('#prWinFacts')).toContainText('Planned');
    ids.order = (await api(context, token, 'GET', '/erp/production')).items[0].id;
  });

  test('raw material issued in part; finished with what was used, the scrap and labour — the cost per unit', async () => {
    const body = page.locator('#prWinBody');
    await body.locator('[data-mode="issue"]').click();
    const row = (name) => body.locator('#piForm tr[data-line]', { hasText: name });
    await expect(row('Steel sheet').locator('[data-issue-qty]')).toHaveValue('100');
    await row('Steel sheet').locator('[data-issue-qty]').fill('60');
    await row('Hinge').locator('[data-issue-qty]').fill('0');
    await row('Lock').locator('[data-issue-qty]').fill('0');
    await page.locator('#piSave').click();
    await expect(toast()).toContainText('Raw material issued to');
    await expect(page.locator('#prWinFacts')).toContainText('In progress');
    expect((await stockOf(ids.steel)).quantity).toBe(40);

    await body.locator('[data-mode="finish"]').click();
    await expect(page.locator('#pfMade')).toHaveValue('5');
    await expect(row('Steel sheet').locator('[data-used-qty]')).toHaveValue('60');
    await expect(row('Hinge').locator('[data-used-qty]')).toHaveValue('20');
    await row('Steel sheet').locator('[data-used-qty]').fill('98');
    await body.locator('#pfForm tr[data-scrap] [data-scrap-qty]').fill('4');
    await expect(body.locator('#pfCosts [data-cost-name]')).toHaveValue('Labour');
    await expect(body.locator('#pfCosts [data-cost-amount]')).toHaveValue('1500');
    await page.locator('#pfSave').click();
    await expect(toast()).toContainText('5 pcs of Steel almirah into stock, at ₹2,024.00 a unit.');
    await expect(page.locator('#prWinFacts')).toContainText('Finished');
    await expect(body.locator('.mf-cost')).toContainText('₹10,120.00');
    await expect(body.locator('.mf-cost')).toContainText('₹2,024.00');
    expect(await stockOf(ids.almirah)).toMatchObject({ quantity: 5, valuePaise: 1012000 });
    expect(await stockOf(ids.steel)).toMatchObject({ quantity: 2 });
    expect(await stockOf(ids.scrap)).toMatchObject({ quantity: 4, valuePaise: 12000 });
  });

  test('the stock ledger shows it; undone, the raw material is back', async () => {
    await page.goto(at('erp-moves.html'));
    const table = page.locator('#mvTable');
    await expect(table).toContainText('Made');
    await expect(table).toContainText('Used in making');
    await expect(page.locator('#mvKind option', { hasText: 'Back from making' })).toHaveCount(1);

    await page.goto(at(`erp-production.html?id=${ids.order}`));
    await expect(page.locator('#prWin')).toHaveClass(/open/);
    page.once('dialog', (dialog) => dialog.accept('Counted wrong'));
    await page.locator('#prWinBody [data-cancel]').click();
    await expect(toast()).toContainText('undone: the raw material is back in stock.');
    await expect(page.locator('#prWinFacts')).toContainText('Cancelled');
    await expect(page.locator('#prWinBody')).toContainText('Counted wrong');
    expect(await stockOf(ids.steel)).toMatchObject({ quantity: 100, valuePaise: 800000 });
    expect(await stockOf(ids.almirah)).toMatchObject({ quantity: 0 });
    expect((await stockOf(ids.hinge)).quantity).toBe(50);
  });

  test('on a phone the BOM form and a production order fit the screen', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    const fits = async () => {
      const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth }));
      expect(widths.page).toBeLessThanOrEqual(widths.view + 1);
    };
    await page.goto(at(`erp-bom.html?id=${ids.bom}`));
    await expect(page.locator('#bmWin')).toHaveClass(/open/);
    await fits();
    await page.locator('#bmWinBody [data-edit]').click();
    await expect(page.locator('#bmModal')).toHaveClass(/open/);
    await expect(page.locator('#bmLines tr.buy-line')).toHaveCount(3);
    await fits();
    await page.goto(at(`erp-production.html?id=${ids.order}`));
    await expect(page.locator('#prWin')).toHaveClass(/open/);
    await fits();
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
