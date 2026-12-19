# agreem360 suite: the ten products in ten phases

Decision D155, 2026-11-14. The owner's ask: build everything that is still "coming soon" —
ERP first — "as you would if you were in my place", and make it really good. The website
already promises ten products besides the CRM (`lp.prod.*`, `js/landing.js` FIELDS,
`agreem360.html`). This plan turns them into ten phases, one product each.

| Phase | Product | One line (as on the website) |
|---|---|---|
| 1 | **ERP** | Stock, purchases, sales and accounts in one system. |
| 2 | **Marketing Automation** | Campaigns that reach the right customer at the right time. |
| 3 | **HRM / HRIS** | Your people, attendance and salaries in one place. |
| 4 | **SCM** | From supplier to customer, every step in view. |
| 5 | **Project Management (PM)** | Every project on time, every task with an owner. |
| 6 | **Business Intelligence (BI)** | Your business in numbers, on one dashboard. |
| 7 | **CMS (websites)** | Your website and its pages, without a developer. |
| 8 | **LMS** | Courses, classes and tests, online. |
| 9 | **ITSM** | IT requests and issues, handled the ITIL way. |
| 10 | **BPM** | Your business's processes, drawn once and run every day. |

---

## 1. How I would think about it in your place

**Where we stand (14 Nov 2026).** The CRM is built (D1–D154): 1,453 backend tests and 101
browser tests green, Hindi everywhere, 20 CRM types, GST invoices, WhatsApp-first. It is not
live yet: the Render service is being made (Free plan) and `crm.agreem360.com` still needs its
DNS record. Nobody pays yet.

**What I would do, and why:**

1. **One suite, not eleven apps.** One sign-in, one company, one bill, one WhatsApp, and the
   same customers, products and team in every product. A customer typed once in the CRM is the
   ERP's party, the BI's number and the website's enquiry. That is what a trader cannot get from
   five separate tools, and it is the reason to buy all of agreem360. Technically: the CRM's
   server grows into the suite; each product is a set of pages, data and permissions under a
   product id, with an app switcher (the nine dots) on every page.
2. **Our customers decide the order.** The CRM is for Indian traders and manufacturers. Their
   next pains, in order: stock, purchases and accounts (ERP) → more customers (Marketing) →
   their staff and salaries (HRM) → suppliers and dispatch (SCM). Then the products every
   business can use (PM, BI, websites), then the ones for particular teams (LMS, ITSM) and
   last the one that ties all of them together (BPM). The website's product bar already shows
   ERP, Marketing and HRM in places 2–4: the plan keeps that order.
3. **A launch version that runs a real business on day one, then Saturdays.** Each phase ships
   the part of the product a small business needs every day — complete, tested, in Hindi, on a
   phone — not a demo. Everything else goes into `docs/SATURDAY_UPDATES.md` and is built when
   customers ask. No fake features: a website page shows only what exists (the D146 rule).
4. **India first, in every product.** GST in every document; Hindi and English; WhatsApp as the
   way everything reaches people (POs to suppliers, payslips to staff, stock alerts to the
   owner, reports at 9 pm); phones on slow networks; Tally-friendly for the CA; rules (GST,
   payroll, e-invoice) checked on the official sites at build time, with "check with your CA"
   where the law decides.
5. **Nothing half-built reaches customers.** Each product has a status — `coming`, `beta`,
   `live` — in one registry. Code can be pushed while a product is built; customers see it only
   when it is `beta` (for chosen companies) or `live`. The CRM's tests stay green in every phase.
6. **Money.** Each product gets its own small plans, and **agreem360 One** bundles them at a
   discount. Every CRM customer gets each new product free for its first 3 months (they give
   the feedback and stay). The numbers are yours: at the end of each phase I ask for them, as
   with D125.
7. **Spend only when it pays.** Render Free carries the CRM's first customers, not a suite:
   move to Starter + a disk (or R2) at the first paying customer, and before Phase 1 goes live.
   Atlas M0 → M10 when the data passes a few hundred MB.

**Before Phase 1 — yours, about an hour:** finish the launch (Render service live,
`crm.agreem360.com`, Google sign-in; `docs/LAUNCH_REHEARSAL.md`), and find 5–10 pilot
businesses (2–3 of them manufacturers). Their stock and purchase habits shape the ERP.

---

## 2. The suite foundation (Phase 1, checkpoint A — every later product uses it)

- **Product registry** `backend/src/constants/suiteProducts.js`: id, names (en/hi), icon,
  status (`coming` / `beta` / `live`), its modules, its menu, its help topics, its sample data.
  The home page, the mother website, the app switcher and the plans all read it.
- **A company's products** `Organization.products`: which products it has on (trial / active /
  off, since when, which plan). Turning a product on adds its menu; turning it off hides it and
  keeps the data.
- **App switcher**: the nine dots in the top bar, on every page and on phones; each product has
  its own menu, and the shared pages (Customers, Products, Team, Settings, Inbox) stay where
  they are.
- **Permissions**: new modules per product (e.g. `inventory`, `purchase`, `accounts`,
  `manufacturing`); the Account Champions grid groups them by product.
- **Plans**: per-product plans and the agreem360 One bundle in `constants/plans.js`; the trial
  and the 3 months free per product; one invoice for everything.
- **Mother website and home page**: a product moves from "Coming soon" to "Beta" / "Live" by its
  registry status; its page gets real screenshots and real prices; "Start free" carries
  `?product=` to sign-up (as D152 does for CRM types).
- **Guards**: the English-text, responsive and storage guards and the browser tests cover every
  new page from its first day.

---

## 3. The ten phases

Each phase runs as before: checkpoints one per "go", tests (`npx jest`, `npm run e2e`), Hindi,
dark mode and a 375 px phone check, a guide in `docs/`, a decision row in the roadmap, commit;
it goes live on a Saturday with your yes (`docs/SATURDAY_UPDATES.md`).

### Phase 1 — ERP: stock, purchases, sales and accounts

**For whom:** traders, wholesalers, distributors and small manufacturers — the CRM's own
customers — who today keep stock in a register and accounts in Tally.

**Built on:** the CRM's products (HSN, GST, units), quotations, orders (transporter, LR,
"reduce stock on dispatch"), GST tax invoices, credit notes, receipts, payment links, Tally
export, Projects' production template.

**Launch version:**

| Checkpoint | What |
|---|---|
| 1A | The suite foundation (section 2) and the ERP's own menu and dashboard (today's sales, stock value, low stock, money to get and to pay). — **built 2026-11-14 (D156, `docs/ERP.md`)**; money to pay comes with purchase (1C). |
| 1B | **Inventory.** Godowns (warehouses); a stock ledger where every movement is a line (opening, received, sold, moved, adjusted, produced) — the CRM's single `stockQty` becomes the opening stock; units with conversions (box = 12 pieces); batches with expiry (pharma, food) and serial numbers (electronics) where a product needs them; reorder levels with a WhatsApp/bell alert; stock value by weighted average; stock summary, movement, ageing and low-stock reports; barcode labels. — **built 2026-11-15 (D157)**; the alert is the bell and web push (WhatsApp needs a template). |
| 1C | **Purchase.** Suppliers (a contact can be a customer, a supplier or both); purchase orders sent as a PDF on WhatsApp; goods received into a godown (part deliveries); purchase bills with input GST (CGST/SGST/IGST, ITC); purchase returns (debit notes); payments to suppliers. — **built 2026-11-16 (D158, `docs/ERP.md` section 5)**; also reverse charge, advances that settle the next bill, payables by age and the purchase register. |
| 1D | **Sales in the ERP.** The CRM's quotation → order → tax invoice, plus delivery challans, sales returns with stock back, price lists, and a quick counter bill. A dispatched order takes stock through the ledger. — **built 2026-11-16 (D159, `docs/ERP.md` section 6)**; the counter takes rates with GST in them and prints an 80 mm receipt; price lists reach the quotation editor. |
| 1E | **Accounts.** Double entry with Indian groups (as Tally's: Capital, Loans, Sundry Debtors and Creditors, Duties & Taxes, Sales, Purchase, Direct/Indirect Expenses …); every sale, purchase, receipt, payment, expense, credit or debit note and stock entry posts itself; journal, contra, payment and receipt vouchers; expenses; cash and bank books; bank reconciliation from a CSV statement; party ledgers and outstanding with ageing; trial balance, profit & loss, balance sheet; GST summaries (GSTR-1, GSTR-3B, the ITC register). The Tally export grows to purchases and journals, so the CA can go on with Tally. — **built 2026-12-07 (D160, `docs/ERP.md` section 7)**; the bank's CSV is read in the browser and matched by amount, GSTR-1 gives the portal's spreadsheets, and stock brought in without a purchase counts as the owner's capital. |
| 1F | **Manufacturing.** Bills of materials; production orders (plan → issue raw material → finished goods in) with consumption and scrap; material cost per unit — **built 2026-12-08 (D162, `docs/ERP.md` section 8)**; with the other costs of making (labour, power) and undo. |
| 1G | **Ship.** Hindi, phones, help topics, ERP sample data per kind of business (the ten on the website: manufacturing, trading, retail, pharma, food, textile, engineering, chemicals, construction, jewellery), browser tests of the three flows (purchase → goods in → bill → payment; order → dispatch → stock → invoice; BOM → production → stock), `docs/ERP.md`, the ERP page live on the website, your prices. — **built 2026-12-19 (D163, `docs/ERP.md` section 9)**: sample companies for the ten kinds, help for ERP's 22 pages, the three flows in a browser, the website page with real screens; the prices are a draft (only at `index.html?product=erp&prices=draft`) for your OK; ERP stays in early access until your go-live Saturday. |

**Later (Saturdays):** e-invoice (IRN) and e-way bill through a GST Suvidha Provider (needs your
GSP account), FIFO valuation, landed cost, multi-level BOM and job work, TDS/TCS, fixed assets
and depreciation, budgets, more than one company in one set of books.

**Done when:** a pilot trader runs a month of buying, selling and stock in it, and its trial
balance matches what their CA expects.

### Phase 2 — Marketing Automation

**For whom:** any business that wants more enquiries and repeat orders.

**Built on:** broadcasts, segments, consent, sequences, the workflow builder, website forms,
ad attribution and the Meta Conversions API, AI writing help.

**Launch version:** 2A email campaigns (Resend) with a block editor, sending limits and
unsubscribe; 2B journeys — one visual flow across WhatsApp, SMS and email with waits,
conditions and goals; 2C landing pages and forms with UTM tracking, coupons and referral codes;
2D a festival calendar (Diwali, Holi, Eid, Pongal, regional dates) with ready campaign ideas in
Hindi and English; 2E reports — reach, clicks, leads, orders and money per campaign, A/B tests;
2F ship (Hindi, phones, guide, website page, prices).

**India first:** SMS DLT templates, WhatsApp template categories and their per-message cost
shown before sending, opt-in proof (DPDP).

### Phase 3 — HRM / HRIS

**For whom:** factories, shops, offices — anyone with staff on a salary.

**Launch version:** 3A employees (not every employee is a CRM user), departments, documents
(only what is needed: PAN, bank details; nothing more than the law asks); 3B attendance —
phone check-in with location, shifts, overtime, an import from biometric machines (CSV); 3C
leave rules, holidays by state, approvals on WhatsApp; 3D payroll — salary structures, PF, ESI,
professional tax by state, TDS on salary, advances, reimbursements, payslips on WhatsApp in
Hindi, the bank transfer file, the PF ECR and ESI files; 3E self-service on the phone and by
WhatsApp ("leave", "payslip"); 3F ship.

**India first:** the four Labour Codes in force since 21 November 2025 (the wage definition,
the PF/ESI ceilings and state rules) are checked on official sources at build time; payroll
results carry "check with your CA" until a pilot's payroll matches theirs for two months.

### Phase 4 — SCM

**For whom:** manufacturers and distributors with many suppliers, godowns and dispatches.

**Built on:** the ERP's stock and purchase, the CRM's transporters and LR numbers.

**Launch version:** 4A a supplier link (no login, like the quotation link): suppliers see the
PO, confirm dates, upload their invoice; 4B requests for quotation and side-by-side comparison;
supplier scores (on time, quality, price); 4C stock transfers between godowns and a reorder
plan from past sales (simple forecasting); 4D dispatch planning — vehicles, transporters,
loading, delivery proof by photo, a tracking link on WhatsApp for the customer; 4E returns;
4F ship.

### Phase 5 — Project Management

**For whom:** interior, construction, solar, agencies, event planners (the CRM types that
already use Projects), and any team with projects.

**Built on:** Projects (D92: templates, milestones, tasks), boards, tasks, calendar.

**Launch version:** 5A Gantt with dependencies and a workload view; 5B timesheets (to HRM
payroll and to client bills); 5C budgets and costs (materials from the ERP, expenses);
5D milestone billing → GST invoice; 5E a client link showing progress and photos (no login);
5F ship.

### Phase 6 — Business Intelligence

**For whom:** the owner who wants one screen for the whole business.

**Built on:** Reports, AI Insights' "ask" box, the data of every product so far.

**Launch version:** 6A a dashboard builder (pick a number, a filter, a chart) across CRM, ERP,
HRM, SCM and PM; 6B ready dashboards per kind of business; 6C scheduled reports on WhatsApp
and email ("today's sales and cash at 9 pm", in Hindi); 6D profit by product, customer and
salesperson (needs ERP costs), cash-flow ahead; 6E questions in Hindi or Hinglish ("is mahine
kitna maal bika?") answered from the numbers, with the numbers shown; 6F ship.

### Phase 7 — CMS (websites)

**For whom:** every small business without a website (most of them).

**Launch version:** 7A a site from a template per kind of business (the 20 CRM types),
blocks (hero, products from the ERP with prices, gallery, real reviews only, map, contact);
7B every form → a CRM lead, the WhatsApp button, the catalog; 7C pages in Hindi and English,
fast on phones, SEO basics (titles, sitemap); 7D a free address (`name.agreem360.com`) and the
customer's own domain with HTTPS; 7E a blog; 7F ship. agreem360's own mother website moves onto
it — we use what we sell.

### Phase 8 — LMS

**For whom:** coaching institutes and schools (the Education CRM type), and businesses
training their own staff.

**Launch version:** 8A courses and lessons (video links or uploads, PDFs); 8B tests with
automatic marks; 8C batches, live class links (Meet/Zoom), attendance; 8D fees with payment
links and instalments; 8E certificates; parents' updates on WhatsApp; 8F ship. Staff training
links to HRM.

### Phase 9 — ITSM

**For whom:** IT teams inside companies, and IT service providers.

**Built on:** Support tickets with SLA (D107), approvals, the ERP's assets.

**Launch version:** 9A a service catalog and an employee portal; 9B incidents, requests,
problems and changes the ITIL way, with approvals for changes; 9C assets (laptops, licences,
who has what) linked to employees (HRM); 9D a knowledge base; 9E intake by email and WhatsApp,
on-call; 9F ship.

### Phase 10 — BPM

**For whom:** any company that wants its own way of working written down once and followed.

**Built on:** the workflow builder, approvals (D77), custom objects, every product above.

**Launch version:** 10A a process designer (start, tasks, approvals, decisions, timers,
parallel steps) with forms; 10B processes that cross products (purchase approval → PO → goods
in; a new employee → HR record → IT laptop → training); 10C a time limit per step and who is
holding it up; 10D a library of ready Indian business processes; 10E process reports; 10F ship
— and the whole suite is live.

---

## 4. The mother website through the phases

- `agreem360.html` and the home page read the product registry: each launch turns a product's
  "Coming soon" into "Live", with real screenshots, its kinds of business and its prices.
- An **agreem360 One** page: the bundle, what is in it, and the 3 months free.
- From Phase 7 the website runs on our own CMS; `agreem360.com` opens it directly (the GoDaddy
  forwarding of `docs/DOMAIN_SETUP.md` G2b until the DNS moves).
- Every claim stays true: numbers come from the server, no invented customers or reviews.

## 5. What you will be asked, and when

| When | What |
|---|---|
| Before Phase 1 | Finish the launch; 5–10 pilot businesses. |
| End of each phase | The product's prices (and the One bundle's); go-live on a Saturday. |
| Phase 1 (later) | A GST Suvidha Provider account for e-invoice and e-way bill, if wanted. |
| Phase 2 | Resend set up (emails), sending domain records in GoDaddy. |
| Phase 3 | A pilot's payroll to compare for two months; their CA's check. |
| Phase 7 | Whether customer websites live on `*.agreem360.com`, and the hosting cost. |
| Phase 8 | Zoom or Google Meet for live classes, if wanted. |
| Hosting | Render Starter + disk (or R2) before Phase 1 goes live; Atlas M10 when data grows. |

## 6. Risks I would watch

- **Too wide, too thin.** Ten products can each end up shallow. The answer: the launch version
  of each must run a real business; depth comes from customers on Saturdays, not from guesses.
- **Accounts and payroll are law.** Wrong numbers lose trust for good. They get the most tests,
  official sources at build time, and a pilot's CA as the judge before "live".
- **Speed of a growing app.** Every phase keeps `npm run bench:scale` under one second for the
  main screens, and new lists page on the server (Phase 3's rule, D115).
- **One server for everything.** The suite stays one service until the numbers say otherwise;
  F6 already made it safe to run on two.
