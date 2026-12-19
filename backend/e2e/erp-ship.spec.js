const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// agreem360 ERP made ready to ship (1G, D163; docs/ERP.md section 9) in a browser. The CRM's order
// through ERP: an order dispatched from its window takes its stock, and its GST tax invoice reaches
// ERP's home and the day book. A sample company: an owner opens one for a kind of business from ERP's
// home, sees it filled, finds the band on every page, goes back to their company, opens the same one
// again (not made twice), and deletes it — on a phone too. The other two flows of 1G are in their own
// files: purchase → goods in → bill → payment (erp-purchase.spec.js) and BOM → production → stock
// (erp-make.spec.js).
test.describe.serial('ERP ready to ship', () => {
  let context;
  let page;
  let token;
  let companyName;
  const ids = {};
  const owner = { email: 'owner@ship.test', name: 'Suresh Agarwal' };
  const admin = { email: 'admin@ship.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@ship.test`;
      admin.email = 'admin-again@ship.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    ({ token } = await signIn(context, owner));
    const me = await api(context, token, 'GET', '/auth/me');
    companyName = me.organization.name;
    await api(context, token, 'PATCH', '/organization', { gstin: '08AAACA5055K1Z7', address: 'MI Road, Jaipur' });

    const adminContext = await browser.newContext();
    const adminSession = await signIn(adminContext, admin);
    const { secret } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/setup');
    const { backupCodes } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/enable', { code: totp.codeAt(totp.base32Decode(secret.replace(/\s/g, '')), Date.now()) });
    await api(adminContext, adminSession.token, 'POST', '/platform/unlock', { code: backupCodes[0] });
    await api(adminContext, adminSession.token, 'POST', `/platform/companies/${me.organization.id}/actions`, { action: 'early', product: 'erp', on: true });
    await adminContext.close();
    await api(context, token, 'POST', '/suite/erp/on');

    // An almirah in stock, and an order for 3 from an accepted quotation.
    ids.almirah = (await api(context, token, 'POST', '/products', { name: 'Steel almirah', unit: 'pcs', pricePaise: 1200000, gstRatePct: 18 })).id;
    await api(context, token, 'POST', '/erp/stock/opening', { productId: ids.almirah, quantity: 10, unitCostPaise: 800000 });
    const contact = await api(context, token, 'POST', '/contacts', { name: 'Ramesh Gupta', company: 'Gupta Furniture House', phone: '+919000030001', city: 'Ajmer' });
    const quotation = await api(context, token, 'POST', '/quotations', { contactId: contact.id, items: [{ productId: ids.almirah, quantity: 3 }] });
    await api(context, token, 'PATCH', `/quotations/${quotation.id}`, { status: 'Accepted' });
    ids.order = (await api(context, token, 'POST', '/orders', { quotationId: quotation.id })).id;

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

  test('an order from the CRM: dispatched, its stock goes out in ERP, its tax invoice reaches ERP\'s home and the day book', async () => {
    await page.goto(at(`Orders.html?id=${ids.order}`));
    await expect(page.locator('#oItems')).toContainText('Steel almirah');
    await page.locator('#oActions [data-move=""]').click();
    await expect(page.locator('#stageOverlay')).toHaveClass(/open/);
    await page.locator('#stageSelect').selectOption('Dispatched');
    await page.locator('#stTransporter').fill('VRL Logistics');
    await page.locator('#stLr').fill('LR-4471');
    if (await page.locator('#stageNotify').isVisible()) await page.locator('#stageNotify').uncheck();
    await page.locator('#stageGo').click();
    await expect(page.locator('#stageOverlay')).not.toHaveClass(/open/);
    await expect(page.locator('#oDispatchedAt')).not.toBeEmpty();

    // ERP's stock: 10 less the 3 that went.
    await page.goto(at('erp-stock.html'));
    await expect(page.locator('#stockTable tr[data-product]', { hasText: 'Steel almirah' }).locator('td').nth(2)).toHaveText('7 pcs');

    // The order's GST tax invoice.
    await page.goto(at(`Orders.html?id=${ids.order}`));
    await page.locator('#oInvoice [data-inv-make]').click();
    await page.locator('#invGo').click();
    await expect(page.locator('#oInvoice')).toContainText(/INV\//);
    const number = (await page.locator('#oInvoice').textContent()).match(/INV\/\d{2}-\d{2}\/\d{4}/)[0]; // the date follows it

    await page.goto(at('erp.html'));
    await expect(page.locator('.erp-list--invoices')).toContainText(number);
    await page.goto(at('erp-vouchers.html'));
    await expect(page.locator('#dvTable')).toContainText(number);
    await expect(page.locator('#dvTable')).toContainText('Gupta'); // the customer's ledger
  });

  test('a sample company: opened for a kind of business, the band on every page, back, opened again and deleted — on a phone too', async () => {
    test.setTimeout(180000);
    await page.goto(at('erp.html'));
    const panel = page.locator('.erp-sample');
    await expect(panel).toBeVisible();
    await panel.locator('#erpSampleKind').selectOption('pharma');
    await panel.locator('#erpSampleOpen').click();
    const band = page.locator('#sampleBand');
    await expect(band).toContainText('Pharma and medical', { timeout: 120000 });
    await expect(band).toContainText(companyName);
    await expect(page.locator('.erp-kpis')).toBeVisible();
    await expect(page.locator('.erp-sample')).toHaveCount(0); // no sample made inside a sample

    // Its own stock, and the band on another page.
    await page.goto(at('erp-stock.html'));
    await expect(page.locator('#stockTable')).toContainText('Paracetamol 650 mg (strip of 15)');
    await expect(page.locator('#stockTable')).not.toContainText('Steel almirah');
    await expect(band).toBeVisible();

    // On a phone the band and its buttons fit.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(at('erp.html'));
    await expect(band).toBeVisible();
    expect(await fits()).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });

    // Back to the real company: its own stock, no band, the panel again.
    await page.locator('#sampleBack').click();
    await expect(page.locator('.erp-sample')).toBeVisible();
    await expect(band).toHaveCount(0);

    // The same kind again opens the one there is; deleting it from inside leads back.
    await page.locator('#erpSampleKind').selectOption('pharma');
    await page.locator('#erpSampleOpen').click();
    await expect(band).toContainText('Pharma and medical', { timeout: 30000 });
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#sampleDelete').click();
    await expect(page.locator('.erp-sample')).toBeVisible();
    await expect(band).toHaveCount(0);
    const session = await page.evaluate(() => localStorage.getItem('crm_session'));
    const me = await api(context, session, 'GET', '/auth/me');
    expect(me.memberships.map((m) => m.organizationName)).toEqual([companyName]);

    // The panel on a phone.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(at('erp.html'));
    await expect(page.locator('.erp-sample')).toBeVisible();
    expect(await fits()).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
