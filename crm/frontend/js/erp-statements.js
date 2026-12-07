/**
 * erp-statements.js — agreem360 ERP → Accounts → Financial statements (D160; docs/ERP.md section 7):
 * the trial balance (every ledger's balance, by group, on a day), profit & loss for a period (the
 * trading account to the gross profit — stock valued from the stock ledger — then the net profit)
 * and the balance sheet on a day (it always balances). Each as a spreadsheet, or printed for the CA.
 * GET /erp/books/trial-balance, /erp/books/profit-loss, /erp/books/balance-sheet.
 */
(function erpStatements() {
  const $ = (id) => document.getElementById(id);
  const { money, params } = erpBooks;
  const TABS = ["tb", "pl", "bs"];
  let current = "tb";
  let seq = 0;
  const csv = {};
  const e = (text) => escapeHtml(String(text ?? ""));
  const ledgerLink = (id, name) => (id ? `<a href="erp-ledgers.html?ledger=${encodeURIComponent(id)}">${e(name)}</a>` : e(name));
  const kpi = (label, value, cls = "") => `<div class="stat-card ${cls}"><div class="label">${e(label)}</div><div class="value">${e(value)}</div></div>`;
  const company = () => (typeof getCompanyInfo === "function" && getCompanyInfo()?.name) || "";
  const printTitle = (title) => `<h2 class="bk-print-title">${e([company(), title].filter(Boolean).join(" — "))}</h2>`;

  // --- the trial balance ------------------------------------------------------------------------------
  async function trialBalance() {
    const asOf = $("fsTo").value || erpBooks.today();
    const data = await crmApi(`/erp/books/trial-balance?asOf=${encodeURIComponent(asOf)}`);
    const diff = data.openingDifferencePaise;
    csv.tb = [[t("erp.bk.col.particulars"), t("erp.bk.col.group"), t("erp.bk.col.debit"), t("erp.bk.col.credit")]];
    const rows = [];
    for (const g of data.groups) {
      rows.push(`<tr class="bk-group-row"><td>${e(erpBooks.groupName(g.key))}</td><td class="num">${e(erpBooks.amount(g.debitPaise))}</td><td class="num">${e(erpBooks.amount(g.creditPaise))}</td></tr>`);
      csv.tb.push([erpBooks.groupName(g.key), "", erpBooks.rs(g.debitPaise), erpBooks.rs(g.creditPaise)]);
      for (const l of g.ledgers) {
        rows.push(`<tr class="bk-sub"><td>${ledgerLink(l.id, l.name)}${l.group !== g.key ? `<small class="erp-sub">${e(erpBooks.groupName(l.group))}</small>` : ""}</td><td class="num">${e(erpBooks.amount(l.debitPaise))}</td><td class="num">${e(erpBooks.amount(l.creditPaise))}</td></tr>`);
        csv.tb.push([l.name, erpBooks.groupName(l.group), erpBooks.rs(l.debitPaise), erpBooks.rs(l.creditPaise)]);
      }
    }
    if (diff) {
      rows.push(`<tr class="bk-group-row"><td>${e(t("erp.bk.fs.openingDiff"))}</td><td class="num">${e(erpBooks.amount(diff < 0 ? -diff : 0))}</td><td class="num">${e(erpBooks.amount(diff > 0 ? diff : 0))}</td></tr>`);
      csv.tb.push([t("erp.bk.fs.openingDiff"), "", erpBooks.rs(diff < 0 ? -diff : 0), erpBooks.rs(diff > 0 ? diff : 0)]);
    }
    csv.tb.push([t("erp.bk.total"), "", erpBooks.rs(data.debitPaise), erpBooks.rs(data.creditPaise)]);
    const agree = data.debitPaise === data.creditPaise;
    return `${printTitle(t("erp.bk.fs.tbTitle", { date: erpFmt.day(asOf) }))}
      <p class="report-note bk-agree${agree ? "" : " is-off"}">${e(t(agree ? "erp.bk.fs.tbAgrees" : "erp.bk.fs.tbOff"))}${diff ? ` ${e(t("erp.bk.fs.openingDiffNote"))}` : ""}</p>
      ${rows.length ? `<div class="report-table bk-statement"><table data-keep-table>
        <thead><tr><th>${e(t("erp.bk.col.particulars"))}</th><th class="num">${e(t("erp.bk.col.debit"))}</th><th class="num">${e(t("erp.bk.col.credit"))}</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
        <tfoot><tr class="bk-total"><td>${e(t("erp.bk.total"))}</td><td class="num">${e(money(data.debitPaise))}</td><td class="num">${e(money(data.creditPaise))}</td></tr></tfoot>
      </table></div>` : erpBooks.emptyHtml(t("erp.bk.fs.nothing"))}`;
  }

  // --- profit & loss --------------------------------------------------------------------------------------
  async function profitLoss() {
    const to = $("fsTo").value || erpBooks.today();
    const from = $("fsFrom").value || erpBooks.yearStart(to);
    const d = await crmApi(`/erp/books/profit-loss?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    csv.pl = [[t("erp.bk.col.particulars"), t("erp.bk.col.amount")]];
    const rows = [];
    // A line: its words (a ledger's linked), the amount; "less" lines are taken off.
    const line = (text, paise, cls = "", less = false, id = null) => {
      rows.push(`<tr class="${cls}"><td>${id ? ledgerLink(id, text) : e(text)}</td><td class="num">${e(`${less && paise ? "− " : ""}${money(paise)}`)}</td></tr>`);
      csv.pl.push([text, erpBooks.rs(less ? -paise : paise)]);
    };
    const section = (key, title, less = false) => {
      const list = d.sections[key];
      if (!list.length) return;
      line(title, d.totals[key], "bk-group-row", less);
      for (const r of list) line(r.name, r.amountPaise, "bk-sub", less, r.id);
    };
    rows.push(`<tr class="bk-head-row"><td colspan="2">${e(t("erp.bk.fs.trading"))}</td></tr>`);
    section("sales", t("erp.bk.fs.sales"));
    section("directIncomes", t("erp.bk.group.direct_incomes"));
    if (d.closingStockPaise) line(t("erp.bk.fs.closingStock"), d.closingStockPaise, "bk-group-row");
    if (d.openingStockPaise) line(t("erp.bk.fs.openingStock"), d.openingStockPaise, "bk-group-row", true);
    if (d.broughtInPaise) line(t("erp.bk.fs.broughtIn"), d.broughtInPaise, "bk-group-row", true);
    section("purchases", t("erp.bk.fs.purchases"), true);
    section("directExpenses", t("erp.bk.group.direct_expenses"), true);
    line(t(d.grossProfitPaise >= 0 ? "erp.bk.fs.grossProfit" : "erp.bk.fs.grossLoss"), Math.abs(d.grossProfitPaise), `bk-result ${d.grossProfitPaise >= 0 ? "is-good" : "is-bad"}`);
    rows.push(`<tr class="bk-head-row"><td colspan="2">${e(t("erp.bk.fs.pl"))}</td></tr>`);
    section("indirectIncomes", t("erp.bk.group.indirect_incomes"));
    section("indirectExpenses", t("erp.bk.group.indirect_expenses"), true);
    line(t(d.netProfitPaise >= 0 ? "erp.bk.fs.netProfit" : "erp.bk.fs.netLoss"), Math.abs(d.netProfitPaise), `bk-result ${d.netProfitPaise >= 0 ? "is-good" : "is-bad"}`);
    return `${printTitle(t("erp.bk.fs.plTitle", { from: erpFmt.day(d.from), to: erpFmt.day(d.to) }))}
      <div class="stat-grid erp-kpis">
        ${kpi(t("erp.bk.fs.sales"), money(d.totals.sales))}
        ${kpi(t(d.grossProfitPaise >= 0 ? "erp.bk.fs.grossProfit" : "erp.bk.fs.grossLoss"), money(Math.abs(d.grossProfitPaise)), d.grossProfitPaise >= 0 ? "success" : "danger")}
        ${kpi(t(d.netProfitPaise >= 0 ? "erp.bk.fs.netProfit" : "erp.bk.fs.netLoss"), money(Math.abs(d.netProfitPaise)), d.netProfitPaise >= 0 ? "success" : "danger")}
      </div>
      <p class="report-note">${e(t("erp.bk.fs.stockNote"))}${d.closingStock?.onChallansPaise ? ` ${e(t("erp.bk.fs.onChallans", { amount: money(d.closingStock.onChallansPaise) }))}` : ""}${d.broughtInPaise ? ` ${e(t("erp.bk.fs.broughtInNote"))}` : ""}</p>
      <div class="report-table bk-statement"><table data-keep-table>
        <thead><tr><th>${e(t("erp.bk.col.particulars"))}</th><th class="num">${e(t("erp.bk.col.amount"))}</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table></div>`;
  }

  // --- the balance sheet ---------------------------------------------------------------------------------
  const sheetGroupName = (g) => (g.key === "profit" ? t("erp.bk.fs.profitAc") : g.key === "opening_difference" ? t("erp.bk.fs.openingDiff") : erpBooks.groupName(g.key));
  const sheetItemName = (i) => (i.stock ? t("erp.bk.fs.closingStock") : i.broughtIn ? t("erp.bk.fs.broughtIn") : i.name);

  function sideHtml(title, groups, total) {
    const rows = [];
    for (const g of groups) {
      rows.push(`<tr class="bk-group-row"><td>${e(sheetGroupName(g))}</td><td class="num">${e(g.amountPaise < 0 ? `− ${money(-g.amountPaise)}` : money(g.amountPaise))}</td></tr>`);
      csv.bs.push([title, sheetGroupName(g), "", erpBooks.rs(g.amountPaise)]);
      for (const i of g.items || []) {
        rows.push(`<tr class="bk-sub"><td>${ledgerLink(i.id, sheetItemName(i))}${i.subGroup && i.subGroup !== "stock_in_hand" ? `<small class="erp-sub">${e(erpBooks.groupName(i.subGroup))}</small>` : ""}</td><td class="num">${e(i.amountPaise < 0 ? `− ${money(-i.amountPaise)}` : money(i.amountPaise))}</td></tr>`);
        csv.bs.push([title, sheetGroupName(g), sheetItemName(i), erpBooks.rs(i.amountPaise)]);
      }
    }
    csv.bs.push([title, t("erp.bk.total"), "", erpBooks.rs(total)]);
    return `<div class="bk-sheet__side">
      <h3 class="erp-rep-title">${e(title)}</h3>
      <div class="report-table bk-statement"><table data-keep-table>
        <thead><tr><th>${e(t("erp.bk.col.particulars"))}</th><th class="num">${e(t("erp.bk.col.amount"))}</th></tr></thead>
        <tbody>${rows.join("") || `<tr><td colspan="2">—</td></tr>`}</tbody>
        <tfoot><tr class="bk-total"><td>${e(t("erp.bk.total"))}</td><td class="num">${e(money(total))}</td></tr></tfoot>
      </table></div>
    </div>`;
  }

  async function balanceSheet() {
    const asOf = $("fsTo").value || erpBooks.today();
    const d = await crmApi(`/erp/books/balance-sheet?asOf=${encodeURIComponent(asOf)}`);
    csv.bs = [[t("erp.bk.fs.side"), t("erp.bk.col.group"), t("erp.bk.col.particulars"), t("erp.bk.col.amount")]];
    const agree = d.liabilitiesPaise === d.assetsPaise;
    return `${printTitle(t("erp.bk.fs.bsTitle", { date: erpFmt.day(asOf) }))}
      <p class="report-note bk-agree${agree ? "" : " is-off"}">${e(t(agree ? "erp.bk.fs.bsAgrees" : "erp.bk.fs.bsOff"))}</p>
      <div class="bk-sheet">
        ${sideHtml(t("erp.bk.fs.liabilities"), d.liabilities, d.liabilitiesPaise)}
        ${sideHtml(t("erp.bk.fs.assets"), d.assets, d.assetsPaise)}
      </div>`;
  }

  // --- the page ------------------------------------------------------------------------------------------
  const DRAW = { tb: trialBalance, pl: profitLoss, bs: balanceSheet };
  async function show(tab) {
    current = TABS.includes(tab) ? tab : "tb";
    document.querySelectorAll("[data-fs-tab]").forEach((button) => {
      const on = button.dataset.fsTab === current;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", String(on));
    });
    $("fsFromWrap").hidden = current !== "pl";
    $("fsToLabel").textContent = t(current === "pl" ? "erp.moves.to" : "erp.bk.asOn");
    const mine = ++seq;
    $("fsBody").innerHTML = erpBooks.loadingHtml();
    try {
      const html = await DRAW[current]();
      if (mine === seq) $("fsBody").innerHTML = html;
    } catch (error) {
      if (mine === seq) $("fsBody").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
    }
  }

  document.querySelector(".report-tabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-fs-tab]");
    if (tab) show(tab.dataset.fsTab);
  });
  for (const id of ["fsFrom", "fsTo"]) $(id).addEventListener("change", () => show(current));
  $("fsCsv").addEventListener("click", () => {
    if (csv[current]) erpBooks.downloadCsv(csv[current], `${{ tb: "trial-balance", pl: "profit-and-loss", bs: "balance-sheet" }[current]}-${$("fsTo").value || erpBooks.today()}.csv`);
  });
  $("fsPrint").addEventListener("click", () => window.print());

  crmI18n.ready.then(() => {
    $("fsTo").value = erpBooks.today();
    $("fsTo").max = erpBooks.today();
    $("fsFrom").value = erpBooks.yearStart();
    show(params.get("tab") || "tb");
  });
})();
