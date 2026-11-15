# agreem360 ERP

Phase 1 of the suite plan (`docs/SUITE_10_PHASES_PLAN.md`). This guide grows with each
checkpoint; what is built is marked with its decision number.

| Checkpoint | What | State |
|---|---|---|
| 1A | The suite foundation and the ERP's home | **Built** (D156, 2026-11-14) |
| 1B | Inventory: godowns, the stock ledger, batches and serials, reorder alerts | **Built** (D157, 2026-11-15) |
| 1C | Purchase: suppliers, purchase orders, goods received, purchase bills | Next |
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

## 4. Stock (D157)

The ERP's stock is a **stock ledger**: every movement is one line, in the product's own unit, + in
and − out, never changed afterwards — a mistake is undone by a reversing line. Each line updates,
together, the godown's balance, the product's total (`Product.stockQty`, which the CRM's pages
read as before) and its value. Stock never goes below zero.

**Pages** (the ERP menu): **Stock**, **Stock ledger**, **Godowns**, **Stock reports**, and
**Barcode labels** (from Stock). They need the **Stock** module (`inventory`): owners and admins
have it; others get it in Account Champions while ERP is on. View sees; create makes entries; edit
changes godowns and stock settings; undo needs the right to delete.

### 4.1 Godowns
- Places stock is kept: a godown, a shop, a factory store. Turning ERP on makes **Main godown**,
  the default: orders take stock from it, and new stock goes there unless another is chosen.
- Add, rename (with a short code and an address), make another the default, archive one that is
  empty (its history stays), bring it back.

### 4.2 The value: weighted average cost
- Stock coming in at a cost moves the product's average; stock going out leaves at the average.
  Moving between godowns does not change the value.
- The cost of stock coming in: the one typed, else the average now, else the product's usual
  **buying rate** (its stock settings).
- When ERP is turned on, every product's quantity becomes its **opening stock** at its buying rate.
  Stock with no cost gets one the first time a buying rate is given (a "Cost given" line, no
  quantity).

### 4.3 Entries (the **Stock entry** window)
One product at a time — scan its barcode, or type its name or SKU — in any of its units, on a day
up to today, with a note:
- **Stock in** (found, a count, other) with its cost; **Stock out** (damaged, expired, a sample,
  used in the business, a count, other).
- **Opening stock**, with its cost per unit.
- **Move between godowns**: what leaves one arrives in the other, with its batches and pieces.
- **Stock count**: what was counted on the shelf; the difference becomes a count line.
- **Undo** (Stock ledger, a product's history): the whole entry, once. Stock from an order is
  undone by the order (cancelled, or back before dispatch).

### 4.4 Units, batches, serial numbers (a product's stock settings)
- **Other units**: e.g. a box of 12 pcs, a bag of 50 kg (up to 5); entries convert to the product's
  own unit and the ledger keeps what was typed.
- **Batches with expiry dates** (medicines, food): stock in needs the batch; stock out takes the
  first to expire unless a batch is chosen.
- **Serial numbers** (fans, phones, motors): one per piece, never in stock twice; stock out takes
  the oldest pieces unless they are chosen. Counted with stock in/out, not a stock count.
- How stock is kept changes only while none is in stock.
- **Reorder level** and the quantity to order; **barcode** (one product's only).

### 4.5 Orders and Products
- With ERP on, a **dispatched order always takes its stock** through the ledger, from the default
  godown (what is there: never below zero); cancelling it, or moving it back before dispatch,
  brings it back. (The CRM's "reduce stock on dispatch" switch is for companies without ERP.)
- A quantity typed on **Products** is a stock count in the default godown (a product's first
  quantity is its opening stock). A product that keeps batches or serial numbers is changed in
  ERP → Stock.
- Turned off and on again, ERP catches up with stock changed meanwhile (one "Brought up to date"
  line per product).

### 4.6 The low-stock bell
A product at or below its reorder level rings the bell (and web push) for owners, admins and whoever
keeps the stock — once, and again only after it was back above the level. Its link opens the
product on Stock. (A WhatsApp alert needs an approved template: a Saturday item.)

### 4.7 Reports and spreadsheets
- **Stock value**: by godown and by category, at the average cost.
- **Stock age**: the oldest stock is taken to go out first (FIFO), so what is left is the latest
  that came in; buckets up to 30, 31–60, 61–90, 91–180, over 180 days.
- **Expiring batches**: within 30 to 365 days, and expired.
- **To reorder**: products at or below their level, how much to order, the cost at the buying rate.
- Each as a spreadsheet; the **stock ledger** too (filtered, up to 10,000 lines).

### 4.8 Barcode labels
Tick products on Stock → **Print labels**: name, price with GST, company name, a **Code 128**
barcode of the product's barcode (or SKU), as many copies as needed, on an A4 sheet (3 × 8) or a
50 × 25 mm label printer. Products with neither get a barcode made from their id ("AG…"), saved
to the product, so a scanner finds them in any stock entry.

### 4.9 The server
`models/Godown.js`, `StockMove.js`, `StockBalance.js`, `StockSerial.js`; `services/inventoryService.js`
(posting, the average, FEFO, serials, reversals, orders, the first use, the bell) and
`services/stockService.js` (godowns, entries, settings, lists, reports, lookup); routes under
`/api/v1/erp/stock…` and `/api/v1/erp/godowns` (`routes/erp.js`, `validators/erp.js`).

## 5. Tests

`backend/src/tests/suite.test.js` (the list, a company's apps, early access, the module, the
home numbers, nothing from another company), `inventory.test.js` (the ledger, the average, units,
batches, serials, godowns, counts and undo, orders and Products, the bell, reports, barcodes, the
module, another company, catching up), `e2e/erp-stock.spec.js` (Stock, an entry, godowns, the
ledger with undo and its spreadsheet, reports, labels, a phone), `backend/e2e/erp.spec.js` (the grid, early access
from the platform, Settings → Apps, the ERP's home on a computer and a phone), the Hindi page
check (`e2e/texts.spec.js`: `erp.html` and the Apps tab).
