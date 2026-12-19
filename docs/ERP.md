# agreem360 ERP

Phase 1 of the suite plan (`docs/SUITE_10_PHASES_PLAN.md`). This guide grows with each
checkpoint; what is built is marked with its decision number.

| Checkpoint | What | State |
|---|---|---|
| 1A | The suite foundation and the ERP's home | **Built** (D156, 2026-11-14) |
| 1B | Inventory: godowns, the stock ledger, batches and serials, reorder alerts | **Built** (D157, 2026-11-15) |
| 1C | Purchase: suppliers, purchase orders, goods received, purchase bills | **Built** (D158, 2026-11-16) |
| 1D | Sales in the ERP: delivery challans, returns, price lists, counter bill | **Built** (D159, 2026-11-16) |
| 1E | Accounts: double entry, books, P&L, balance sheet, GST summaries, Tally | **Built** (D160, 2026-12-07) |
| 1F | Manufacturing: bills of materials and production | **Built** (D162, 2026-12-08) |
| 1G | Ship: Hindi, phones, help, sample data, browser tests, website page, prices | **Built** (D163, 2026-12-19); prices are a draft for the owner's OK |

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
- **Coming next in ERP**: what checkpoints 1B–1F brought, so early-access companies could tell us
  what they needed first — shown until the last of them was built (1F, D162), and again whenever a
  checkpoint adds a line (`NEXT` in `js/erp.js`).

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

## 5. Purchase (D158)

What the company buys, from whom, what came in and what it owes. Its pages need the **Purchase**
module (`purchase`, Settings → Team & Access, shown while ERP is on): view, create, edit (and send
or close an order); **delete** = cancel a goods receipt, bill, debit note or payment (agents need
the extra "delete" grant). Owners and admins have all of it. Suppliers' numbers are not hidden from
agents (D65 hides customers' numbers; whoever buys must call the supplier).

Every document has its own number per financial year (April–March): `PO/26-27/0001` purchase
order, `GRN/…` goods received, `PB/…` purchase bill, `DN/…` debit note, `PAY/…` payment.
Amounts are paise; rates are before GST; dates are India days.

### 5.1 Suppliers (`erp-suppliers.html`)
Name, contact person, mobile (kept as +91…, WhatsApp), GSTIN (its first two digits are the state),
address, credit days (a bill is due that many days after its date), an opening balance (owed to
them, or paid ahead), bank and UPI. One supplier per GSTIN and per name. **A contact can be a
customer, a supplier or both**: "Fill from a CRM contact" copies a CRM contact and links it (once).
A supplier's window: what is owed and paid ahead, bills to pay, orders still to come, the ledger
(every bill, debit note and payment with the running balance) and its details; archive / bring back.

### 5.2 GST of a purchase
The supplier supplies; the place of supply is the company's own state (Settings → Company: its
GSTIN, else its state). Supplier in the same state: CGST + SGST (UTGST in a Union Territory);
another state: IGST; supplier's state not known: the company's own state is assumed (a warning).
A bill may say otherwise ("GST on the bill": CGST + SGST or IGST, as the supplier charged it).
Totals are rounded to the rupee as Settings → Billing says, or to the round off typed from the bill.

### 5.3 Purchase orders (`erp-purchase-orders.html`)
Lines: products (searched or scanned; their HSN, unit and GST rate come with them, the rate is the
usual buying rate per the unit chosen — a box of 12 costs 12 pieces) or lines of their own
(freight, a service); discount %; deliver by; deliver to (a godown); terms (empty: the last order's).
**Send on WhatsApp** opens WhatsApp on the person's own phone or computer with the message (English
or Hindi, as the page) and the order's PDF link `/po/<signed id>` (no sign-in, cannot be guessed,
`routes/purchaseOrderLinks.js`); the order is marked Sent. The PDF says PURCHASE ORDER, the
supplier's block, the place of supply, the lines with GST, the totals, the terms and where to
deliver. An order can be changed while nothing has come against it; **Cancel** when nothing came,
**Close** when part came and the rest will not. States: Not sent, Sent, Part received, Received,
Closed, Cancelled; late = past its date and still waiting.

### 5.4 Goods received (`erp-grn.html`)
Against an order — each line shows what is still to come; enter what came now (part deliveries,
as many as needed; never more than ordered: the extra is received without the order) — or without
an order. Into a godown, on a day, with the supplier's challan number; batches with expiry and
serial numbers for products that keep them. Each line goes into the stock ledger as **Received
from a supplier** at its rate before GST (the order's rate after its discount): the GST is claimed
back as input tax, so it is not the stock's cost. The product's usual buying rate becomes that rate.
A receipt not on a bill can be cancelled while its goods are still in stock (its stock goes back
out; once some of it has gone out, return it with a debit note instead).

### 5.5 Purchase bills (`erp-bills.html`, tab Bills)
Recorded as the supplier wrote it: their bill number (once per supplier — a bill entered twice is
refused), bill date (not after today), due date (bill date + credit days, or typed). The goods on it
either **came with the bill** (they come into stock now: a goods receipt is made with it), or were
**already received** (tick the goods receipts it covers; their lines fill the bill; a receipt is
billed once), or there are **none** (services, freight, expenses). Quantities that differ from what
came in are a warning, not a stop. **Input tax credit**: the bill's GST can be claimed (untick when it
cannot). **Reverse charge**: the supplier charges no GST; the company pays it to the government and
claims it back, so the supplier is owed the value before GST. Amounts are not edited afterwards
(cancel and enter again); the supplier's number, due date, ITC and note can be. Cancelling a bill:
goods it brought in go back out, receipts it named can be billed again, what was paid on it settles
the next bills. **Purchase register**: a spreadsheet of bills and debit notes with the supplier's
GSTIN and state, taxable value, CGST, SGST/UTGST, IGST, round off, total, ITC and reverse charge.

### 5.6 Debit notes (tab Debit notes)
Against a bill (never more than is left of it) or the supplier alone (an amount they give back).
**Goods go back** takes them out of a godown (Returned to a supplier, at the note's rate); without
it the note is only money (a rate difference, a shortage). Cancelling it brings the goods back.

### 5.7 Payments and what is owed (tabs Payments, To pay)
A payment (cash, bank transfer, UPI, cheque; UTR or cheque number) settles the bills ticked with it
first, then the oldest; what is left waits as an **advance** and settles the next bill when it comes.
What each bill still needs is worked out again from all of a supplier's documents whenever one
changes (`purchaseService.settle`): the opening balance and bills are owed, debit notes settle their
own bill first, payments their chosen bills, then the oldest first. Cancelling a payment makes what
it settled owed again. **To pay**: what is owed, overdue and paid ahead; by how late (not due, 1–30,
31–60, over 60 days); due in the next 7 days; most overdue; by supplier with **Pay**. The ERP's home
shows money to pay next to money to come in.

### 5.8 The server
`models/Supplier.js`, `PurchaseOrder.js`, `GoodsReceipt.js`, `PurchaseBill.js` (bills and debit
notes), `SupplierPayment.js`, `schemas/purchaseParts.js`; `services/purchaseService.js` (numbers,
GST of a purchase, lines, suppliers, settle, ledger, payables, the forms' context and products),
`purchaseOrderService.js` (orders, the PDF and link, goods receipts in and out of stock),
`purchaseBillService.js` (bills, debit notes, payments, the register); routes under
`/api/v1/erp/suppliers`, `/purchase-orders`, `/goods-receipts`, `/purchase-bills`,
`/debit-notes`, `/supplier-payments`, `/payables`, `/purchase/context`, `/purchase/products`
(`routes/erp.js`, `validators/purchase.js`). Stock lines of purchases are `ref.kind: 'purchase'`
and are undone only by cancelling their document.

## 6. Sales (D159)

The CRM's quotation → order → tax invoice stays as it is (with ERP on a dispatched order takes its
stock through the ledger, D157). ERP adds the counter bill, delivery challans, sales returns and
price lists. Their pages need the **ERP sales** module (`sales`): view, create, edit (price
lists); **delete** = cancel a delivery challan. A sales return makes a credit note, so — as the
CRM's credit notes — owners and admins record them. The ERP menu is now in three groups: Sales,
Purchase and Stock.

### 6.1 Price lists (`erp-price-lists.html`)
Dealer, Wholesale, Retail … A list sells every product at its selling price less its discount (%),
or at a rate of its own for a product. A customer (CRM contact, `Contact.priceListId`) is put on a
list from the list's window; their list's rates come on quotations (the editor says so when the
customer is chosen; `GET /erp/price-lists/for`, any member of a company with ERP on), on delivery
challans and on the counter bill. One list is the counter's (default, for a walk-in customer).
Rates are before GST.

### 6.2 The counter bill (`erp-counter.html`)
A sale over the counter in one go. Scan a barcode (scanned again: one more) or search; the rate is
the list's — the customer's, else the counter's — and may be typed with GST in it (a shop's MRP,
"Rates include GST"; the GST is taken out exactly as the server does). Units (2 box of 10), a
discount %, the batch or serial numbers for products that keep them. A customer if known (their
list comes with them; a GSTIN for a business), else a walk-in customer. Paid in cash (the change to
give back is shown), UPI or card (with its reference), or on credit. Saved, it is an order (source
counter) delivered at once, its stock out of the godown chosen (never below zero: the bill is
refused), its tax invoice and its payment (paid in full: Payment Collected; part paid: the rest
due). Over the counter the place of supply is the company's own state. The receipt prints on an
80 mm label printer; the tax invoice as a PDF; a thank-you on WhatsApp. F2 saves, F4 starts the
next bill. A tax invoice needs the company's GSTIN and address (Settings → Company).

### 6.3 Delivery challans (`erp-challans.html`)
Goods out of a godown without a tax invoice (GST Rule 55): sent ahead of the bill, on approval,
for job work, or for another reason. Its lines go out of stock (**Sent on a delivery challan**) at
the customer's list value; the PDF (DELIVERY CHALLAN, the consignee, values with GST, transport)
goes with the goods. **Goods came back**: into stock again (**Back on a delivery challan**) in the
same batches and pieces, at the cost they left at. What the customer keeps of goods sent ahead or
on approval: **Make the invoice** — an order (source challan, delivered; its goods left on the
challan, so it never takes stock again) with its tax invoice; the challan is closed. Cancelled, that
order opens the challan again. A challan with nothing back or invoiced can be cancelled (its goods
come back). Job work and other goods are never invoiced: they come back.

### 6.4 Sales returns (`erp-returns.html`)
Find the tax invoice (number, order or customer); enter what came back on each line (never more
than is left on the invoice). A credit note is made against the invoice (its GST taken back, as the
CRM's credit notes) and the goods come back into stock (**Back from an order**) at the cost they went
out at, in the same batches and pieces — into the godown they left from, or another. Untick "Goods
come back into stock" for a credit note alone (damaged, kept by the customer); only goods that went
out with the order through the stock ledger can come back. Should the goods fail to go back, the
credit note stands and the return says so (add them with a stock entry).

### 6.5 The server
`models/PriceList.js`, `DeliveryChallan.js`, `SalesReturn.js`; `Contact.priceListId`;
`Order.source` counter | challan with `challanId`; the stock ledger's kinds `challan_out` /
`challan_in`, and `returnedQty` / `returnOf` on its lines: part of an out line comes back
(`inventoryService.bringBack`) — and an order or challan undone later only brings back the rest.
An order's line in another unit of its product takes its stock in the product's own unit.
`services/priceListService.js`, `services/salesService.js` (context, products, customers, counter,
challans with PDF, returns); routes under `/api/v1/erp/price-lists`, `/sales/…`, `/counter`,
`/challans`, `/returns`, `/invoices/:id/pdf` (`routes/erp.js`, `validators/sales.js`).

## 7. Accounts (D160)

The books in double entry, in Tally's groups (so a CA reads them at once). Every document posts its
own voucher; what has no document is entered by hand. The pages need the **ERP accounts** module
(`books`): view; create (vouchers, expenses, a bank statement); edit (ledgers, matching);
**delete** = cancel a voucher entered by hand. The ERP menu has a fourth group, Accounts.

### 7.1 Ledgers and groups (`erp-ledgers.html`)
The 25 groups of Tally's chart (Capital Account, Loans, Current Liabilities with Duties & Taxes and
Sundry Creditors, Fixed Assets, Current Assets with Bank Accounts, Cash-in-Hand and Sundry Debtors,
Sales and Purchase Accounts, Direct and Indirect Incomes and Expenses …; `constants/accountGroups.js`).
The company's own ledgers are made once and stay in their group (Cash, Bank, Sales, Sales Returns,
Purchase, Purchase Returns, Output and Input CGST / SGST / IGST, GST payable on reverse charge, Round
Off, Walk-in Customers, Capital — named as in the company's Tally settings where it set them), with
everyday expense and income ledgers to start (Rent, Salaries, Electricity, Bank Charges, Interest
Received …). A customer (CRM contact) and a supplier get their own ledger in Sundry Debtors / Sundry
Creditors when a document first needs it. New ledgers in any group, with an opening balance (Dr or
Cr; a supplier's comes from the supplier, D158), a GSTIN, a bank's details; archived, a ledger stays
in old vouchers. A ledger's window is its statement for a period with the running balance (each
line opens its voucher) and a spreadsheet; **Cash book** and **Bank book** open the cash and bank
ledgers.

### 7.2 The day book (`erp-vouchers.html`)
Every voucher of a period: Sales, Credit note, Receipt, Purchase, Debit note, Payment (from the
documents: tax invoices, credit notes, payment receipts, purchase bills, debit notes, payments to
suppliers — kept in step with them whenever the books open, `syncBooks`), and Payment, Receipt,
Contra and Journal entered by hand (numbered PV/RV/CV/JV per financial year, `PV/26-27/0001`). A
voucher's window shows its lines, who entered it, the document it came from (with a link); a
document's voucher changes and goes with its document only. **New voucher**: the ledgers typed and
picked, Dr or Cr, the amounts (with two lines the other follows); it saves only balanced — a payment
or receipt goes through cash or a bank, a contra only between them. **Add an expense**: the expense
ledger, paid from (cash, a bank, or owed), the amount before GST and the rate on its bill (CGST +
SGST, or IGST from another state): the input GST goes to the Input ledgers for GSTR-3B.

### 7.3 Financial statements (`erp-statements.html`)
**Trial balance** as on a day: every group with its ledgers, debits and credits — they agree; opening
balances that do not agree show their difference on a line of its own (as Tally). **Profit & loss**
for a period: the trading account (sales, direct incomes, closing stock, opening stock, stock brought
in, purchases, direct expenses → gross profit), then indirect incomes and expenses → net profit.
Stock is valued from the stock ledger at its cost (D157), goods out on delivery challans included;
stock entered without a purchase (opening, counts, new costs) is brought in by the owner — like a
purchase here and capital on the balance sheet. **Balance sheet** as on a day: liabilities (capital
with the profit, loans, current liabilities) and assets (fixed, current with the closing stock) — the
two sides agree. Each prints (company name and title) and downloads as a spreadsheet.

### 7.4 Outstanding (`erp-outstanding.html`)
What customers owe and what is owed to suppliers as on a day, bill by bill: money received or paid
settles the bill it names, else the oldest first; what is left over is an advance. By age 0–30,
31–60, 61–90 and over 90 days from the bill's date; a party's window lists its bills and opens its
ledger; a spreadsheet.

### 7.5 GST returns (`erp-gst.html`)
For a month, from the tax invoices, credit notes, purchase bills, debit notes and expenses.
**GSTR-1**: B2B (4A), B2C large (5: another state, over ₹1 lakh an invoice), B2C small (7: by state
and rate), credit notes registered (9B) and unregistered (9B), exports (6A), the HSN summary (12) —
each table a spreadsheet in the portal's columns (`GET /erp/books/gstr1.csv?table=`). **GSTR-3B**:
3.1 outward supplies (taxable, zero-rated, inward on reverse charge), 4 eligible ITC (reverse charge
and all other), 6 tax to pay after ITC set off as the law says (IGST first, then CGST and SGST),
what carries forward, and reverse charge paid in cash. **ITC register**: the month's purchase bills,
debit notes and expenses with their input tax (bills without ITC and reverse charge marked); a
spreadsheet to match with GSTR-2B.

### 7.6 Bank reconciliation (`erp-bank.html`)
Pick a bank ledger and bring in its statement: the bank's CSV from net banking is read in the
browser — the header row and its columns found by their names (date, narration, reference,
withdrawal / deposit or one amount column with Dr / Cr, balance; dates day first or month first),
checked and previewed — and sent as lines (`POST /erp/books/bank/:id/statement`, at most 5,000 at a
time; lines brought in before are skipped). Each line is matched with the bank's entry in the books
of the same amount on the same side, up to a week apart. An open line's window: match it by hand to
an entry of the same amount, **make a voucher** of what only the bank knew (charges, interest: a
payment or receipt on this bank, matched at once), or leave it out; a matched line can be unmatched.
The reconciliation: four figures — balance as per books, deposits not cleared, cheques not
presented, the balance as per bank — and under them the statement's last balance, which agrees with
the books or differs (a line still to match).

### 7.7 Tally
With ERP on, Settings → Billing → Tally has a third part: ERP's own books — purchase bills, debit
notes, payments, journals, contras and receipts entered by hand (sales, credit notes and receipts
of documents are the parts above) — and their ledgers in Tally's groups (a supplier with its GSTIN
and state, a GST ledger with its duty head, opening balances): `part=books-ledgers` then
`part=books-vouchers`.

### 7.8 The server
`models/AccountLedger.js`, `Voucher.js` (lines of debits and credits that balance; `source` the
document, unique per document), `BankStatementLine.js`, `BooksState.js` (what was synced);
`DeliveryChallan.invoicedAt` / `invoicedCostPaise` for stock on challans. `services/booksService.js`
(ledgers, posting and syncing documents, vouchers, expenses), `booksReportsService.js` (trial
balance, profit & loss, balance sheet, outstanding), `gstReturnsService.js` (GSTR-1 with its CSVs,
GSTR-3B, the ITC register), `bankRecService.js`; `tallyService.js` (the books parts); routes under
`/api/v1/erp/books/…` (`routes/erp.js`, `validators/books.js`).

## 8. Manufacturing (D162)

Making goods from raw material: what a product takes (its bill of materials), production orders that
issue the raw material and bring in what was made, and what one piece really cost. The pages need the
**Manufacturing** module (`manufacturing`): view; create (a BOM, plan production, issue raw material,
finish); edit (change or archive a BOM); **delete** = cancel a production order (a finished one: undo
it). The ERP menu has a group of its own, Manufacturing.

### 8.1 Bills of materials (`erp-bom.html`)
A BOM says what makes a quantity of a product (1 almirah, or a batch of 10 litres): its raw material —
each a product, in its own unit —, the scrap or by-products it leaves (into stock at their value, which
comes off the cost; never a product with serial numbers), and the other costs of making it (labour,
power, job work, packing). It shows what that comes to at today's stock costs (each material's average
cost, else its buying rate), in all and per unit, and names the materials with no cost yet. A product
may have more than one BOM: its first is its default, another can be made the default, and archived
ones stay for the orders made from them. A product is never one of its own materials, directly or round
about (A from B, B from A), and a material is listed once. A product that is made can be a material of
another (a part made first, in a production order of its own).

### 8.2 Production (`erp-production.html`)
**Plan production**: the product, its BOM (the default first), how many, the day it is to be made
(ahead too), the godown the raw material comes from and the one what is made goes into; the form shows
what it needs against the stock (what is short in red) and what it should cost. The order
(`PRD/26-27/0001`) keeps the materials it needs (the BOM's, for the quantity; whole pieces of products
with serial numbers), the scrap expected and the other costs. **Issue raw material**: what is still to
issue, or what is typed per line, out of its godown (stock kind *Used in making*; batches that expire
first and the oldest serial numbers go first; never more than the godown has) — the order is in
progress. **Finish**: how many were made (and rejected in making, which is not stocked), what each
material really used — more is issued as it finishes, what was left over comes back into stock (*Back
from making*, at the cost it went out at) —, the scrap into stock (at its cost, or a value typed), the
other costs, and a batch (with its expiry) or serial numbers for a product that keeps them. What was
made comes into its godown (*Made*) at **its cost: the materials used, less the scrap, plus the other
costs**, kept on the order with the cost per unit. An order can be finished without issuing first: the
plan is issued as it finishes. **Cancel**: the raw material issued comes back. A finished order can be
**undone** while what it made (and its scrap) is still in the godown: it goes out again (*Making
undone*) and the raw material comes back. The page shows what is planned, in progress and finished this
month, and what that made is worth.

### 8.3 The stock and the books
The stock ledger keeps the value: materials leave at their average cost and what is made comes in at
its cost, so the stock's value grows only by the other costs. The books' closing stock counts them, as
Tally values stock: the money paid for labour or power is entered in the day book as the expense it is
(Wages, Power — direct expenses), and the part of it in goods still in stock is in the closing stock.
Production is not *stock brought in*.

### 8.4 The server
`models/BillOfMaterials.js` (items, scrap, other costs; one default per product, a unique index),
`ProductionOrder.js` (materials planned / issued / back and what they cost, scrap, other costs, the
cost); stock kinds `consumption`, `consumption_return`, `production_in`, `production_undo` (a reversal
turns one into its pair). `services/productionService.js` (BOMs with their cost and the loop check;
plan, issue, finish, cancel), routes under `/api/v1/erp/boms` and `/api/v1/erp/production`
(`routes/erp.js`, `validators/production.js`); the `PRD/` numbers in `purchaseService.numberFor`.

## 9. Ready to ship (D163)

ERP stays in **early access** for pilot companies (the owner's choice, 2026-12-08): a company gets it
from the platform admin, as in section 1. The go-live Saturday, and the prices, are the owner's.

### 9.1 Sample companies
An owner or admin sees ERP filled before typing anything of their own: **Try ERP with a sample
company** on the ERP's home, a kind of business (the website's ten), **Open the sample company**.
It is a company of its own — "Rathore Steel Furniture (sample)" and so on — so the real company's
stock, books and GST series are never touched, and nothing of the real company is copied into it.
The person becomes its owner and moves into it, as a company switch does.

| Kind | Sample company | Kind | Sample company |
|---|---|---|---|
| Manufacturing | Rathore Steel Furniture | Textile and garments | Surat Shirts & Co. |
| Trading and distribution | Agarwal Traders | Engineering and auto parts | Precision Auto Components |
| Retail and supermarkets | Sai Super Bazaar | Chemicals and plastics | Ganga Polymers |
| Pharma and medical | Shree Ganesh Medical Agencies | Construction and real estate | Shivam Buildcon |
| Food processing | Annapurna Namkeen Udyog | Jewellery | Shree Laxmi Jewellers |

Each is filled the way that business works (`constants/erpSamples.js`): its own GSTIN, state and
address; products with HSN codes and GST rates, with batches and expiry or serial numbers where that
trade keeps them (pharma, food, engineering, jewellery); one or two godowns besides the main one; two
suppliers and one or two customers; a purchase from order to goods in, the bill and its payment (in
full or half), and an order still open; counter bills (cash, UPI, card or on credit) and, for the
trader and the garment maker, a delivery challan; a bill of materials and production in the six
that make things; an expense with GST. It is filled **through the API itself**, as a
person would type it, so every rule, number series and posting applies (`services/sampleCompanyService.js`);
if anything fails, the person is moved back and the half-made sample removed.

A band on every page says it is a sample company, of which kind, and that the real company is not
touched, with **Back to** *the company* and, for its owner, **Delete the sample company** (asked
first; everything in it goes at once, and the person is back in their company). One sample at a time
for each person: the same kind again opens the one there is; another kind asks them to delete it
first (409 `SAMPLE_EXISTS`, with the way to open it). No sample is made from inside a sample.

The server: `Organization.sample` {from, kind, createdById, at} (an index on `from`), `POST
/suite/erp/sample` {kind} (owners and admins of a company that may use ERP; 201 with the new sign-in)
and `POST /suite/erp/sample/delete` (its owner, from inside it); `/auth/me` gives `organization.sample`
{kind, fromId, fromName}. The page: `js/erp.js` (the panel), `js/app.js` (`mountSampleBand`, and
`crmEnterCompany` for the switch).

### 9.2 Help
The help centre lists ERP's 22 pages, each with its steps and a link to open it, while the company
has ERP on (`js/help.js` `ERP_TOPICS`; English and Hindi).

### 9.3 The three flows in a browser
Purchase → goods in → bill → payment (`e2e/erp-purchase.spec.js`); order → dispatch → stock → tax
invoice, with the invoice on the ERP's home and in the day book (`e2e/erp-ship.spec.js`); BOM →
production → stock (`e2e/erp-make.spec.js`). `erp-ship.spec.js` also opens a sample company, goes
back, opens the same one again and deletes it, on a computer and a phone.

### 9.4 The website
`index.html?product=erp` reads the product list (`GET /site/products`): for ERP in beta it says
**Early access** (the tag, the heading's line, the tab's title) and shows four real screens of the
sample factory instead of "Coming soon" (`img/landing/erp-home.webp`, `erp-stock.webp`, `erp-bom.webp`,
`erp-gst.webp`: 1280×800 WebP, drawn at 1360 CSS px on the test server; the band and the 2-step
login reminder are hidden for the picture, the captions say it is sample data). Pricing says ERP is
free while in early access and every company still gets its first 90 days free.

**Draft prices** (for the owner's OK; shown only at `index.html?product=erp&prices=draft`, marked
*Draft*; not enforced in the app — ERP's billing comes with its go-live):

| Plan | A month (+ 18% GST) | A year | Users | Godowns | What it has |
|---|---|---|---|---|---|
| Shop | ₹999 | ₹5,299 | 3 | 1 | Stock (batches, serials, labels); counter bills, sales returns, price lists; purchase orders, goods in, bills, payments; GST invoices, GSTR-1, GSTR-3B, Tally export |
| Business | ₹2,499 | ₹13,299 | 10 | 5 | Shop's, and delivery challans; the books: day book, ledgers, P&L, balance sheet, bank reconciliation |
| Factory | ₹4,999 | ₹26,699 | 25 | Any | Business's, and manufacturing: bills of materials, production, the cost of one piece |

A year is about 5.33 months' price, as the CRM's plans (D125). The numbers live in `js/landing.js`
(`DRAFT_PLANS`); once approved they move to `constants/plans.js` with the billing.

## 10. Tests

`backend/src/tests/suite.test.js` (the list, a company's apps, early access, the module, the
home numbers, nothing from another company), `inventory.test.js` (the ledger, the average, units,
batches, serials, godowns, counts and undo, orders and Products, the bell, reports, barcodes, the
module, another company, catching up), `purchase.test.js` (suppliers and CRM contacts, the forms' products,
orders with CGST + SGST or IGST and their WhatsApp link and PDF, part deliveries, bills from receipts
or with their goods, duplicates, debit notes with goods back, payments and advances, the ledger,
payables by age, reverse charge, cancelling, the register, the module, another company),
`e2e/erp-purchase.spec.js` (a supplier, an order sent on WhatsApp, goods in part, the bill and a payment,
To pay, the bill form on a phone), `sales.test.js` (price lists, the counter bill with change, rates with
GST, never below zero, challans out / back / invoiced / cancelled / reopened, serials back as they went,
returns with the credit note and the stock, the module, another company), `e2e/erp-sales.spec.js` (price
lists, two counter bills, a challan, a return, the quotation editor, a phone), `books.test.js` (the
documents posting themselves, expenses / receipts / contras / journals and their rules, statements, the
trial balance, profit & loss with stock and a balance sheet that balances, outstanding by bill and age,
GSTR-1 / GSTR-3B / ITC, bank reconciliation, cancelling, opening differences, Tally, the module, another
company), `e2e/erp-books.spec.js` (the day book, a receipt and an expense, ledgers and a bank book, the
statements, outstanding, GST returns, a bank statement from a CSV, Tally, a phone), `manufacturing.test.js`
(bills of materials, their cost, one default, never made from themselves; planning, issuing in parts,
finishing with what was used, the scrap and other costs; the stock and the books after it; finishing in
one go; cancelling and undoing; a batch; the module; another company), `e2e/erp-make.spec.js` (a BOM
typed in, production planned, issued in part and finished, the stock ledger, undone, a phone), `e2e/erp-stock.spec.js` (Stock, an entry, godowns, the
ledger with undo and its spreadsheet, reports, labels, a phone), `backend/e2e/erp.spec.js` (the grid, early access
from the platform, Settings → Apps, the ERP's home on a computer and a phone), the Hindi page
check (`e2e/texts.spec.js`: the ERP's pages and the Apps tab), `erpSample.test.js` (a manufacturer's
sample filled and the owner moved into it, all ten kinds filled, back and delete, one at a time, only
owners and admins of a company that may use ERP), `e2e/erp-ship.spec.js` (the CRM's order dispatched
and invoiced through ERP; a sample company opened, left, opened again and deleted, on a phone too).
