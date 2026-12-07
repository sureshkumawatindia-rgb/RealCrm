/**
 * erp-outstanding.js — agreem360 ERP → Accounts → Outstanding (D160; docs/ERP.md section 7): what
 * each customer still owes (and each supplier is owed), bill by bill, on a day — a payment or note
 * settles the bill it names, the rest the oldest first — and how old it is (0–30, 31–60, 61–90 and
 * over 90 days). A party's window lists its bills.
 * GET /erp/books/outstanding?kind=customer|supplier&asOf.
 */
(function erpOutstanding() {
  const $ = (id) => document.getElementById(id);
  const { money, params } = erpBooks;
  const AGES = [["0-30", "a30"], ["31-60", "a60"], ["61-90", "a90"], ["90+", "over90"]];
  const ageName = (bucket) => t(`erp.bk.os.age.${AGES.find(([b]) => b === bucket)?.[1] || "a30"}`);
  const state = { kind: "customer", data: null };
  let seq = 0;
  const e = (text) => escapeHtml(String(text ?? ""));
  const kpi = (label, value, sub = "", cls = "") => `<div class="stat-card ${cls}"><div class="label">${e(label)}</div><div class="value">${e(value)}</div>${sub ? `<div class="report-note">${e(sub)}</div>` : ""}</div>`;
  const plural = (n, key) => t(`${key}.${n === 1 ? "one" : "many"}`, { n: Number(n || 0).toLocaleString("en-IN") });
  const ageBadge = (bucket) => `<span class="badge ${bucket === "90+" ? "badge-danger" : bucket === "61-90" ? "badge-warning" : "badge-neutral"}">${e(ageName(bucket))}</span>`;

  function render(d) {
    const customer = d.kind === "customer";
    const ages = AGES.map(([bucket], i) => kpi(ageName(bucket), money(d.buckets[bucket].duePaise), plural(d.buckets[bucket].count, "erp.bk.os.bills"), d.buckets[bucket].duePaise && i >= 2 ? (i === 3 ? "danger" : "warning") : ""));
    const rows = d.parties.map((p) => `<tr data-party="${e(p.id)}" tabindex="0">
      <td><b>${e(p.name)}</b>${p.gstin ? `<small class="erp-sub" translate="no">${e(p.gstin)}</small>` : ""}</td>
      <td class="num">${e(p.bills.length)}</td>
      <td class="num">${p.bills.length ? e(t("erp.rep.days", { n: p.oldestDays })) : "—"}</td>
      <td class="num"><b>${e(erpBooks.amount(p.duePaise))}</b></td>
      <td class="num">${e(erpBooks.amount(p.advancePaise))}</td>
    </tr>`).join("");
    return `<div class="stat-grid erp-kpis">
        ${kpi(t(customer ? "erp.bk.os.toReceive" : "erp.bk.os.toPay"), money(d.duePaise), plural(d.parties.filter((p) => p.duePaise).length, customer ? "erp.bk.os.customersCount" : "erp.bk.os.suppliersCount"), d.duePaise ? "warning" : "success")}
        ${d.advancePaise ? kpi(t(customer ? "erp.bk.os.advanceIn" : "erp.bk.os.advanceOut"), money(d.advancePaise)) : ""}
      </div>
      <div class="stat-grid erp-kpis bk-ages">${ages.join("")}</div>
      <p class="report-note">${e(t("erp.bk.os.note"))}</p>
      ${d.parties.length ? `<div class="report-table erp-click-table"><table>
        <thead><tr><th>${e(t(customer ? "erp.bk.os.customer" : "erp.bk.os.supplier"))}</th><th class="num">${e(t("erp.bk.os.billsCol"))}</th><th class="num">${e(t("erp.rep.oldest"))}</th><th class="num">${e(t("erp.bk.os.due"))}</th><th class="num">${e(t("erp.bk.os.advance"))}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : erpBooks.emptyHtml(t(customer ? "erp.bk.os.noneCustomers" : "erp.bk.os.noneSuppliers"))}`;
  }

  async function load() {
    const mine = ++seq;
    const asOf = $("osAsOf").value || erpBooks.today();
    $("osBody").innerHTML = erpBooks.loadingHtml();
    document.querySelectorAll("[data-os-tab]").forEach((button) => {
      const on = button.dataset.osTab === state.kind;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", String(on));
    });
    try {
      const d = await crmApi(`/erp/books/outstanding?kind=${state.kind}&asOf=${encodeURIComponent(asOf)}`);
      if (mine !== seq) return;
      state.data = d;
      $("osBody").innerHTML = render(d);
    } catch (error) {
      if (mine === seq) $("osBody").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
    }
  }

  // --- a party's bills ---------------------------------------------------------------------------------
  function openParty(id) {
    const p = state.data?.parties.find((x) => String(x.id) === String(id));
    if (!p) return;
    $("osWinTitle").textContent = p.name;
    $("osWinFacts").innerHTML = [
      `<b>${e(t("erp.bk.os.dueLine", { amount: money(p.duePaise) }))}</b>`,
      p.advancePaise ? e(t("erp.bk.os.advanceLine", { amount: money(p.advancePaise) })) : "",
      p.gstin ? `<span translate="no">${e(p.gstin)}</span>` : "",
    ].filter(Boolean).join(" · ");
    $("osWinBody").innerHTML = `
      <div class="erp-item-actions"><a class="btn btn-outline btn-sm" href="erp-ledgers.html?ledger=${encodeURIComponent(p.id)}"><i class="fa-solid fa-list-ul"></i> ${e(t("erp.bk.os.openLedger"))}</a></div>
      ${p.bills.length ? `<div class="report-table"><table>
        <thead><tr><th>${e(t("erp.bk.os.bill"))}</th><th>${e(t("erp.dn.date"))}</th><th class="num">${e(t("erp.bk.os.billAmount"))}</th><th class="num">${e(t("erp.bk.os.due"))}</th><th>${e(t("erp.bk.os.age"))}</th></tr></thead>
        <tbody>${p.bills.map((b) => `<tr>
          <td><b translate="no">${e(b.opening ? t("erp.bk.os.opening") : b.number)}</b></td>
          <td>${e(b.opening ? "—" : erpFmt.day(b.date))}</td>
          <td class="num">${e(money(b.amountPaise))}</td>
          <td class="num"><b>${e(money(b.duePaise))}</b></td>
          <td>${ageBadge(b.bucket)} <small>${e(t("erp.rep.days", { n: b.days }))}</small></td>
        </tr>`).join("")}</tbody>
      </table></div>` : erpBooks.emptyHtml(t("erp.bk.os.onlyAdvance"))}`;
    $("osWin").classList.add("open");
  }
  const closeParty = () => $("osWin").classList.remove("open");

  function downloadCsv() {
    const d = state.data;
    if (!d) return;
    const rows = [[t(d.kind === "customer" ? "erp.bk.os.customer" : "erp.bk.os.supplier"), "GSTIN", t("erp.bk.os.bill"), t("erp.dn.date"), t("erp.bk.os.billAmount"), t("erp.bk.os.due"), t("erp.bk.os.days"), t("erp.bk.os.age")]];
    for (const p of d.parties) {
      for (const b of p.bills) rows.push([p.name, p.gstin, b.opening ? t("erp.bk.os.opening") : b.number, b.opening ? "" : b.date.slice(0, 10), erpBooks.rs(b.amountPaise), erpBooks.rs(b.duePaise), b.days, ageName(b.bucket)]);
      if (p.advancePaise) rows.push([p.name, p.gstin, t("erp.bk.os.advance"), "", "", erpBooks.rs(-p.advancePaise), "", ""]);
    }
    erpBooks.downloadCsv(rows, `outstanding-${d.kind}s-${d.asOf}.csv`);
  }

  erpBooks.modal($("osWin"), closeParty);
  document.querySelector(".report-tabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-os-tab]");
    if (!tab) return;
    state.kind = tab.dataset.osTab === "supplier" ? "supplier" : "customer";
    load();
  });
  $("osBody").addEventListener("click", (event) => {
    const row = event.target.closest("[data-party]");
    if (row) openParty(row.dataset.party);
  });
  $("osBody").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-party]");
    if (row && event.key === "Enter") openParty(row.dataset.party);
  });
  $("osAsOf").addEventListener("change", load);
  $("osCsv").addEventListener("click", downloadCsv);

  crmI18n.ready.then(() => {
    $("osAsOf").value = erpBooks.today();
    $("osAsOf").max = erpBooks.today();
    if (params.get("kind") === "supplier") state.kind = "supplier";
    load();
  });
})();
