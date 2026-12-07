/**
 * erp-gst.js — agreem360 ERP → Accounts → GST returns (D160; docs/ERP.md section 7): a month's
 * GSTR-1 in its tables (B2B, B2C large, B2C small, credit notes to registered and unregistered
 * buyers, exports, the HSN summary, documents issued — each table also as a spreadsheet), GSTR-3B
 * (output tax, reverse charge, input tax credit, what is left to pay) and the ITC register.
 * GET /erp/books/gstr1 (+ gstr1.csv), /erp/books/gstr3b, /erp/books/itc.
 */
(function erpGst() {
  const $ = (id) => document.getElementById(id);
  const { money, params } = erpBooks;
  const TABS = ["gstr1", "gstr3b", "itc"];
  let current = "gstr1";
  let seq = 0;
  let itcRows = null;
  const e = (text) => escapeHtml(String(text ?? ""));
  const pct = (rate) => `${Number(rate || 0)}%`;
  const kpi = (label, value, sub = "") => `<div class="stat-card"><div class="label">${e(label)}</div><div class="value">${e(value)}</div>${sub ? `<div class="report-note">${e(sub)}</div>` : ""}</div>`;
  const table = (heads, rows, numeric) => `<div class="report-table"><table>
      <thead><tr>${heads.map((h, i) => `<th${numeric.includes(i) ? ' class="num"' : ""}>${e(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((cell, i) => `<td${numeric.includes(i) ? ' class="num"' : ""}>${e(cell)}</td>`).join("")}</tr>`).join("")}</tbody>
    </table></div>`;
  const month = () => $("gsMonth").value;

  // The last two years' months, newest first.
  function monthOptions() {
    const today = erpBooks.today();
    let [y, m] = today.split("-").map(Number);
    const options = [];
    for (let i = 0; i < 24; i += 1) {
      const value = `${y}-${String(m).padStart(2, "0")}`;
      const label = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(crmI18n.locale(), { month: "long", year: "numeric", timeZone: "UTC" });
      options.push(erpBuy.opt(value, label));
      m -= 1;
      if (!m) {
        m = 12;
        y -= 1;
      }
    }
    $("gsMonth").innerHTML = options.join("");
  }

  const gstDay = (day) => (day ? erpFmt.day(`${day}T12:00:00+05:30`) : "—");

  // --- GSTR-1 -----------------------------------------------------------------------------------------------
  const TABLES = [
    ["b2b", "4A", [["erp.bk.gst.col.gstin", (r) => r.gstin], ["erp.bk.gst.col.name", (r) => r.name], ["erp.bk.gst.col.invoice", (r) => r.number], ["erp.dn.date", (r) => gstDay(r.date)], ["erp.bk.gst.col.value", (r) => money(r.valuePaise), 1], ["erp.bk.gst.col.pos", (r) => r.placeOfSupply], ["erp.bk.gst.col.rate", (r) => pct(r.ratePct), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1], ["erp.bk.gst.col.igst", (r) => money(r.igstPaise), 1], ["erp.bk.gst.col.cgst", (r) => money(r.cgstPaise), 1], ["erp.bk.gst.col.sgst", (r) => money(r.sgstPaise), 1]]],
    ["b2cl", "5", [["erp.bk.gst.col.invoice", (r) => r.number], ["erp.dn.date", (r) => gstDay(r.date)], ["erp.bk.gst.col.value", (r) => money(r.valuePaise), 1], ["erp.bk.gst.col.pos", (r) => r.placeOfSupply], ["erp.bk.gst.col.rate", (r) => pct(r.ratePct), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1], ["erp.bk.gst.col.igst", (r) => money(r.igstPaise), 1]]],
    ["b2cs", "7", [["erp.bk.gst.col.pos", (r) => r.placeOfSupply], ["erp.bk.gst.col.rate", (r) => pct(r.ratePct), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1], ["erp.bk.gst.col.igst", (r) => money(r.igstPaise), 1], ["erp.bk.gst.col.cgst", (r) => money(r.cgstPaise), 1], ["erp.bk.gst.col.sgst", (r) => money(r.sgstPaise), 1]]],
    ["cdnr", "9B", [["erp.bk.gst.col.gstin", (r) => r.gstin], ["erp.bk.gst.col.name", (r) => r.name], ["erp.bk.gst.col.note", (r) => r.number], ["erp.dn.date", (r) => gstDay(r.date)], ["erp.bk.gst.col.original", (r) => r.originalNumber], ["erp.bk.gst.col.rate", (r) => pct(r.ratePct), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1], ["erp.bk.gst.col.igst", (r) => money(r.igstPaise), 1], ["erp.bk.gst.col.cgst", (r) => money(r.cgstPaise), 1], ["erp.bk.gst.col.sgst", (r) => money(r.sgstPaise), 1]]],
    ["cdnur", "9B", [["erp.bk.gst.col.note", (r) => r.number], ["erp.dn.date", (r) => gstDay(r.date)], ["erp.bk.gst.col.original", (r) => r.originalNumber], ["erp.bk.gst.col.rate", (r) => pct(r.ratePct), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1], ["erp.bk.gst.col.igst", (r) => money(r.igstPaise), 1]]],
    ["exp", "6A", [["erp.bk.gst.col.invoice", (r) => r.number], ["erp.dn.date", (r) => gstDay(r.date)], ["erp.bk.gst.col.value", (r) => money(r.valuePaise), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1]]],
    ["hsn", "12", [["erp.bk.gst.col.hsn", (r) => r.hsnSac || "—"], ["erp.col.unit", (r) => r.unit], ["erp.col.quantity", (r) => erpFmt.qty(r.quantity), 1], ["erp.bk.gst.col.value", (r) => money(r.valuePaise), 1], ["erp.bk.gst.col.rate", (r) => pct(r.ratePct), 1], ["erp.bk.gst.col.taxable", (r) => money(r.taxablePaise), 1], ["erp.bk.gst.col.igst", (r) => money(r.igstPaise), 1], ["erp.bk.gst.col.cgst", (r) => money(r.cgstPaise), 1], ["erp.bk.gst.col.sgst", (r) => money(r.sgstPaise), 1]]],
  ];

  async function gstr1() {
    const d = await crmApi(`/erp/books/gstr1?month=${encodeURIComponent(month())}`);
    const docsLine = (range, key) => (range ? t(key, { from: range.from, to: range.to, n: range.count }) : "");
    const empty = [];
    const sections = [];
    for (const [key, number, columns] of TABLES) {
      const rows = d[key];
      if (!rows.length) {
        empty.push(t(`erp.bk.gst.t.${key}`));
        continue;
      }
      const numeric = columns.map((c, i) => (c[2] ? i : -1)).filter((i) => i >= 0);
      sections.push(`<section class="bk-gst-table">
        <div class="bk-gst-head">
          <h3 class="erp-rep-title">${e(t("erp.bk.gst.tableNo", { number }))} · ${e(t(`erp.bk.gst.t.${key}`))} <small>${e(t("erp.bk.gst.rows", { n: rows.length }))}</small></h3>
          <button class="btn btn-outline btn-sm" type="button" data-gst-csv="${key}"><i class="fa-solid fa-file-csv"></i> ${e(t("erp.moves.csv"))}</button>
        </div>
        <p class="bk-hint">${e(t(`erp.bk.gst.t.${key}.text`))}</p>
        ${table(columns.map((c) => t(c[0])), rows.map((r) => columns.map((c) => c[1](r))), numeric)}
      </section>`);
    }
    return `<div class="stat-grid erp-kpis">
        ${kpi(t("erp.bk.gst.invoices"), d.totals.invoices, docsLine(d.docs.invoices, "erp.bk.gst.docRange"))}
        ${kpi(t("erp.bk.gst.creditNotes"), d.totals.creditNotes, docsLine(d.docs.creditNotes, "erp.bk.gst.docRange"))}
        ${kpi(t("erp.bk.gst.taxable"), money(d.totals.taxablePaise))}
        ${kpi(t("erp.bk.gst.tax"), money(d.totals.taxPaise))}
      </div>
      ${sections.join("") || erpBooks.emptyHtml(t("erp.bk.gst.noSales"))}
      ${empty.length && sections.length ? `<p class="report-note">${e(t("erp.bk.gst.emptyTables", { list: empty.join(", ") }))}</p>` : ""}`;
  }

  // --- GSTR-3B ------------------------------------------------------------------------------------------------
  async function gstr3b() {
    const d = await crmApi(`/erp/books/gstr3b?month=${encodeURIComponent(month())}`);
    const heads = [t("erp.bk.gst.col.particulars"), t("erp.bk.gst.col.taxable"), t("erp.bk.gst.col.igst"), t("erp.bk.gst.col.cgst"), t("erp.bk.gst.col.sgst")];
    const row = (label, x, withTaxable = true) => [label, withTaxable ? money(x.taxablePaise) : "—", money(x.igstPaise), money(x.cgstPaise), money(x.sgstPaise)];
    const toPay = d.toPayPaise.igstPaise + d.toPayPaise.cgstPaise + d.toPayPaise.sgstPaise;
    const rcm = d.reverseChargeCashPaise.igstPaise + d.reverseChargeCashPaise.cgstPaise + d.reverseChargeCashPaise.sgstPaise;
    return `<div class="stat-grid erp-kpis">
        ${kpi(t("erp.bk.gst.3b.payCash"), money(toPay + rcm), rcm ? t("erp.bk.gst.3b.payCashRcm", { amount: money(rcm) }) : "")}
        ${kpi(t("erp.bk.gst.3b.itcTotal"), money(d.itc.total.igstPaise + d.itc.total.cgstPaise + d.itc.total.sgstPaise))}
      </div>
      <h3 class="erp-rep-title">${e(t("erp.bk.gst.3b.t31"))}</h3>
      ${table(heads, [row(t("erp.bk.gst.3b.outward"), d.outward), row(t("erp.bk.gst.3b.zero"), d.zeroRated), row(t("erp.bk.gst.3b.rcmIn"), d.reverseCharge)], [1, 2, 3, 4])}
      <h3 class="erp-rep-title">${e(t("erp.bk.gst.3b.t4"))}</h3>
      ${table(heads, [row(t("erp.bk.gst.3b.itcRcm"), d.itc.reverseCharge, false), row(t("erp.bk.gst.3b.itcOther"), d.itc.other, false), row(t("erp.bk.gst.3b.itcNet"), d.itc.total, false)], [1, 2, 3, 4])}
      <h3 class="erp-rep-title">${e(t("erp.bk.gst.3b.t6"))}</h3>
      ${table([t("erp.bk.gst.col.particulars"), t("erp.bk.gst.col.igst"), t("erp.bk.gst.col.cgst"), t("erp.bk.gst.col.sgst")], [
        [t("erp.bk.gst.3b.payable"), money(d.toPayPaise.igstPaise), money(d.toPayPaise.cgstPaise), money(d.toPayPaise.sgstPaise)],
        [t("erp.bk.gst.3b.carry"), money(d.carryForwardPaise.igstPaise), money(d.carryForwardPaise.cgstPaise), money(d.carryForwardPaise.sgstPaise)],
        [t("erp.bk.gst.3b.rcmCash"), money(d.reverseChargeCashPaise.igstPaise), money(d.reverseChargeCashPaise.cgstPaise), money(d.reverseChargeCashPaise.sgstPaise)],
      ], [1, 2, 3])}
      <p class="report-note">${e(t("erp.bk.gst.3b.note"))}</p>`;
  }

  // --- the ITC register -----------------------------------------------------------------------------------------
  async function itc() {
    const d = await crmApi(`/erp/books/itc?month=${encodeURIComponent(month())}`);
    itcRows = d;
    const kind = (r) => t(`erp.bk.gst.kind.${r.kind}`);
    const flags = (r) => [r.itcEligible ? "" : t("erp.bk.gst.noItc"), r.reverseCharge ? t("erp.bk.gst.rcm") : ""].filter(Boolean).join(" · ");
    return `<div class="stat-grid erp-kpis">
        ${kpi(t("erp.bk.gst.3b.itcTotal"), money(d.totals.igstPaise + d.totals.cgstPaise + d.totals.sgstPaise), t("erp.bk.gst.itcSub", { taxable: money(d.totals.taxablePaise) }))}
      </div>
      <div class="bk-gst-head"><p class="bk-hint bk-hint--flush">${e(t("erp.bk.gst.itcNote"))}</p><button class="btn btn-outline btn-sm" type="button" data-itc-csv><i class="fa-solid fa-file-csv"></i> ${e(t("erp.moves.csv"))}</button></div>
      ${d.rows.length ? `<div class="report-table"><table>
        <thead><tr><th>${e(t("erp.dn.date"))}</th><th>${e(t("erp.bk.gst.col.document"))}</th><th>${e(t("erp.bk.gst.col.party"))}</th><th class="num">${e(t("erp.bk.gst.col.taxable"))}</th><th class="num">${e(t("erp.bk.gst.col.igst"))}</th><th class="num">${e(t("erp.bk.gst.col.cgst"))}</th><th class="num">${e(t("erp.bk.gst.col.sgst"))}</th></tr></thead>
        <tbody>${d.rows.map((r) => `<tr${r.itcEligible ? "" : ' class="is-undone"'}>
          <td>${e(erpFmt.day(r.date))}</td>
          <td><b translate="no">${e(r.number)}</b><small class="erp-sub">${e([kind(r), r.supplierInvoiceNo, flags(r)].filter(Boolean).join(" · "))}</small></td>
          <td>${e(r.party || "—")}${r.gstin ? `<small class="erp-sub" translate="no">${e(r.gstin)}</small>` : ""}</td>
          <td class="num">${e(money(r.taxablePaise))}</td><td class="num">${e(money(r.igstPaise))}</td><td class="num">${e(money(r.cgstPaise))}</td><td class="num">${e(money(r.sgstPaise))}</td>
        </tr>`).join("")}</tbody>
        <tfoot><tr class="bk-total"><td colspan="3">${e(t("erp.bk.gst.itcClaim"))}</td><td class="num">${e(money(d.totals.taxablePaise))}</td><td class="num">${e(money(d.totals.igstPaise))}</td><td class="num">${e(money(d.totals.cgstPaise))}</td><td class="num">${e(money(d.totals.sgstPaise))}</td></tr></tfoot>
      </table></div>` : erpBooks.emptyHtml(t("erp.bk.gst.noItcRows"))}`;
  }

  function itcCsv() {
    const d = itcRows;
    if (!d) return;
    erpBooks.downloadCsv([
      [t("erp.dn.date"), t("erp.bk.gst.col.document"), t("erp.bk.gst.col.supplierNo"), t("erp.bk.gst.col.party"), t("erp.bk.gst.col.gstin"), t("erp.bk.gst.col.taxable"), t("erp.bk.gst.col.igst"), t("erp.bk.gst.col.cgst"), t("erp.bk.gst.col.sgst"), t("erp.bk.gst.col.claim"), t("erp.bk.gst.rcm")],
      ...d.rows.map((r) => [r.date, `${t(`erp.bk.gst.kind.${r.kind}`)} ${r.number}`, r.supplierInvoiceNo, r.party, r.gstin, erpBooks.rs(r.taxablePaise), erpBooks.rs(r.igstPaise), erpBooks.rs(r.cgstPaise), erpBooks.rs(r.sgstPaise), t(r.itcEligible ? "erp.bk.yes" : "erp.bk.no"), t(r.reverseCharge ? "erp.bk.yes" : "erp.bk.no")]),
    ], `itc-register-${d.month}.csv`);
  }

  // --- the page --------------------------------------------------------------------------------------------------
  const DRAW = { gstr1, gstr3b, itc };
  async function show(tab) {
    current = TABS.includes(tab) ? tab : "gstr1";
    document.querySelectorAll("[data-gs-tab]").forEach((button) => {
      const on = button.dataset.gsTab === current;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", String(on));
    });
    const mine = ++seq;
    $("gsBody").innerHTML = erpBooks.loadingHtml();
    try {
      const html = await DRAW[current]();
      if (mine === seq) $("gsBody").innerHTML = html;
    } catch (error) {
      if (mine === seq) $("gsBody").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
    }
  }

  document.querySelector(".report-tabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-gs-tab]");
    if (tab) show(tab.dataset.gsTab);
  });
  $("gsBody").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-gst-csv]");
    if (button) {
      const table = button.dataset.gstCsv;
      try {
        await crmDownload(`/erp/books/gstr1.csv?month=${encodeURIComponent(month())}&table=${encodeURIComponent(table)}`, `gstr1-${table}-${month()}.csv`);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.bk.loadFailed")), "error");
      }
    } else if (event.target.closest("[data-itc-csv]")) itcCsv();
  });
  $("gsMonth").addEventListener("change", () => show(current));
  $("gsRefresh").addEventListener("click", () => show(current));

  crmI18n.ready.then(() => {
    monthOptions();
    if (/^\d{4}-\d{2}$/.test(params.get("month") || "")) $("gsMonth").value = params.get("month");
    show(params.get("tab") || "gstr1");
  });
})();
