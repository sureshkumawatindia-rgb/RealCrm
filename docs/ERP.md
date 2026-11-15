# agreem360 ERP

Phase 1 of the suite plan (`docs/SUITE_10_PHASES_PLAN.md`). This guide grows with each
checkpoint; what is built is marked with its decision number.

| Checkpoint | What | State |
|---|---|---|
| 1A | The suite foundation and the ERP's home | **Built** (D156, 2026-11-14) |
| 1B | Inventory: godowns, the stock ledger, batches and serials, reorder alerts | Next |
| 1C | Purchase: suppliers, purchase orders, goods received, purchase bills | — |
| 1D | Sales in the ERP: delivery challans, returns, price lists, counter bill | — |
| 1E | Accounts: double entry, books, P&L, balance sheet, GST summaries, Tally | — |
| 1F | Manufacturing: bills of materials and production | — |
| 1G | Ship: Hindi, phones, help, sample data, browser tests, website page, prices | — |

## 1. The agreem360 apps (D156)

The CRM is one product of the agreem360 suite. The others are **apps** a company turns on.

- **The product list** — `backend/src/constants/suiteProducts.js`: the CRM and the ten products
  of the plan, in its order, each with a status:
  - `coming`: only on the website, as "Coming soon"; nobody can turn it on.
  - `beta` (shown as **Early access**): the companies the platform admin chose can turn it on.
  - `live`: every company can turn it on.
  Everything that shows a product reads this list: the apps grid, Settings → Apps, the platform
  admin page, the home page and agreem360's website (`GET /api/v1/site/products`). A product
  changes its status there only. ERP is `beta`.
- **A company's apps** — `Organization.suite.apps` (on/off, since when, free until) and
  `Organization.suite.early` (products in early access given by the platform admin);
  `services/suiteService.js`. Turned on the first time, an app is **free for 90 days** (the plan's
  "3 months free"); turning it off and on again does not restart them. Turning it off hides it
  from everyone's menu; its data stays. The prices come at each product's launch.
- **The apps grid** — the grid button before every page's title (`app.js` `crmApps`) lists every
  product: the CRM, the apps on (the page's own app marked "You are here"), the ones an owner or
  admin can turn on now (with **Turn on**), and the ones in early access or coming soon. Owners and
  admins also have **Manage apps**.
- **Settings → Apps** (owners and admins, `js/settings-apps.js`): every product with its state, its
  free days left, **Open**, **Turn on** and **Turn off**.
- **Platform admin → Companies → Change → Early access to a product**: give or take early access
  (audited `platform.early`; taking it away also turns the app off). The company's row shows
  "ERP: early access" (and "on").
- **Permissions** — each app has its own module (ERP: `erp`). Owners and admins have it; others
  need it in Account Champions, where it is offered only while the company has the app on. An app's
  modules are never in the company menu's list of pages to hide (D76): the app itself is on or off.
- **The server** checks both on every call: `requireApp('erp')` (403 `APP_OFF`) and the module
  (403 `FORBIDDEN`).
- **Every page** learns the company's apps from `GET /auth/me` (`organization.apps`).

## 2. The ERP's home (D156)

`erp.html` (`js/erp.js`, `css/erp.css`), with its own menu: ERP home, Products, Quotations,
Orders and Settings (the sales documents and products are the CRM's, shared). The sidebar reads
"agreem360 ERP". `GET /api/v1/erp/summary` (`services/erpService.js`) gives the **whole
company's** numbers — whoever has the ERP module sees them, not only their own orders:

- **Sales today and this month**: GST tax invoices less credit notes, by invoice date (India's
  day and month); and orders booked (not cancelled), by order date.
- **Money to come in**: orders not cancelled or collected with money still due (as
  `GET /orders/dues`), by the order's age: up to 30 days, 31–60, over 60.
- **Stock**: products that keep a count, how many are out, and their value at the selling price
  — until the stock ledger (1B) brings godowns, every movement and the weighted average cost; the
  six lowest.
- **The latest tax invoices and credit notes** (to their order).
- **Coming next in ERP**: what checkpoints 1B–1F bring, so early-access companies can tell us
  what they need first.

ERP off for the company: the page says so, with **Open Settings → Apps** for owners and admins.
No ERP module: the page says whom to ask.

## 3. The website (D156)

On the home page and agreem360's website, a product in early access reads **Early access** (not
"Soon"); its product page says that chosen businesses use it free while it is built with them,
and keeps "Tell us you need it". Prices and screens stay "Coming soon" until its launch.

## 4. Tests

`backend/src/tests/suite.test.js` (the list, a company's apps, early access, the module, the
home numbers, nothing from another company), `backend/e2e/erp.spec.js` (the grid, early access
from the platform, Settings → Apps, the ERP's home on a computer and a phone), the Hindi page
check (`e2e/texts.spec.js`: `erp.html` and the Apps tab).
