const { test, expect } = require('@playwright/test');
const totp = require('../src/utils/totp');
const { signIn, api, page: at } = require('./helpers');

// The agreem360 suite's foundation and the ERP's home (D156; docs/SUITE_10_PHASES_PLAN.md Phase 1,
// docs/ERP.md): the apps grid before every page's title, ERP waiting for early access, the platform
// admin giving it, the owner turning it on in Settings → Apps, and the ERP's own home — on a
// computer and on a phone.
test.describe.serial('agreem360 apps and the ERP', () => {
  let context;
  let page;
  let token;
  let companyId;
  const owner = { email: 'owner@erp.test', name: 'Meera Joshi' };
  const admin = { email: 'admin@erp.test', name: 'Platform Admin' }; // listed in e2e/server.js
  const pageErrors = [];

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.retry || testInfo.repeatEachIndex) {
      owner.email = `owner-${testInfo.repeatEachIndex}-${testInfo.retry}@erp.test`;
      admin.email = 'admin-again@erp.test';
    }
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    ({ token } = await signIn(context, owner));
    companyId = (await api(context, token, 'GET', '/auth/me')).organization.id;
    await api(context, token, 'POST', '/products', { name: 'Cotton yarn', unit: 'kg', pricePaise: 25000, stockQty: 40 });
    await api(context, token, 'POST', '/products', { name: 'Dye red', unit: 'ltr', pricePaise: 50000, stockQty: 0 });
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

  test('the apps grid shows the CRM here, ERP in early access and the others coming soon', async () => {
    await page.goto(at('dashboard.html'));
    await page.locator('#crmAppsBtn').click();
    const panel = page.locator('#crmAppsPanel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.crm-apps__tile')).toHaveCount(11);
    await expect(panel.locator('.crm-apps__tile.is-here')).toContainText('CRM');
    const erp = panel.locator('.crm-apps__tile', { hasText: 'Enterprise Resource Planning' });
    await expect(erp).toContainText('Early access');
    await expect(erp.locator('[data-app-on]')).toHaveCount(0); // not yet given to this company
    await expect(panel.locator('.crm-apps__tile', { hasText: 'Business Intelligence' })).toContainText('Coming soon');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page.locator('#crmAppsBtn')).toBeFocused();
  });

  test('once the platform gives early access, the owner turns ERP on in Settings → Apps and opens it from the grid', async ({ browser }) => {
    const adminContext = await browser.newContext();
    const adminSession = await signIn(adminContext, admin);
    const { secret } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/setup');
    const { backupCodes } = await api(adminContext, adminSession.token, 'POST', '/auth/totp/enable', { code: totp.codeAt(totp.base32Decode(secret.replace(/\s/g, '')), Date.now()) });
    await api(adminContext, adminSession.token, 'POST', '/platform/unlock', { code: backupCodes[0] });
    const row = await api(adminContext, adminSession.token, 'POST', `/platform/companies/${companyId}/actions`, { action: 'early', product: 'erp', on: true });
    expect(row.early).toEqual(['erp']);
    await adminContext.close();

    await page.goto(at('Settings.html?tab=apps'));
    const erpRow = page.locator('[data-app-row="erp"]');
    await expect(erpRow).toContainText('Ready to turn on');
    await erpRow.locator('[data-apps-on]').click();
    await expect(erpRow).toContainText('On');
    await expect(erpRow).toContainText('Free for 90 more days.');

    await page.goto(at('dashboard.html'));
    await page.locator('#crmAppsBtn').click();
    await page.locator('#crmAppsPanel a.crm-apps__tile', { hasText: 'Enterprise Resource Planning' }).click();
    await expect(page).toHaveURL(/erp\.html$/);
    await expect(page.locator('.sidebar-brand small')).toHaveText('agreem360 ERP');
    await expect(page.locator('#erpEarly')).toBeVisible();
    await expect(page.locator('#erpBody .stat-card')).toHaveCount(6); // with money to pay (D158)
    await expect(page.locator('.erp-list').first()).toContainText('Dye red');
    await expect(page.locator('#erpBody')).toContainText('Out of stock');
    await expect(page.locator('.erp-next__list li')).toHaveCount(1); // manufacturing (stock came in D157, purchase in D158, sales in D159, accounts in D160)
    // In the ERP the grid marks the ERP as the app this page belongs to.
    await page.locator('#crmAppsBtn').click();
    await expect(page.locator('#crmAppsPanel .crm-apps__tile.is-here')).toContainText('ERP');
  });

  test('on a phone the ERP\'s home fits the screen, and turned off it says how to turn it on again', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(at('erp.html'));
    await expect(page.locator('#erpBody .stat-card').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await api(context, token, 'POST', '/suite/erp/off');
    await page.reload();
    await expect(page.locator('.erp-blocked')).toContainText('ERP is not on for your company');
    await expect(page.locator('.erp-blocked a[href="Settings.html?tab=apps"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
