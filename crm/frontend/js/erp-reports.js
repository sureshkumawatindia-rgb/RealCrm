/**
 * erp-reports.js — agreem360 ERP → Stock reports (D157; docs/ERP.md): what the stock is worth (by
 * godown and category), how old it is (the oldest stock taken to go out first), the batches that
 * expire soon, and what to reorder — each also as a spreadsheet.
 * GET /erp/stock/reports/valuation|ageing|expiry|low.
 */
(function erpReports() {
  const $ = (id) => document.getElementById(id);
  const TABS = ["valuation", "ageing", "expiry", "low"];
  const AGES = ["0-30", "31-60", "61-90", "91-180", "180+"];
  const loaded = {};
  let current = "valuation";
  const csvRows = {};

  const table = (heads, rows, numeric = []) => (rows.length
    ? `<div class="report-table"><table><thead><tr>${heads.map((h, i) => `<th${numeric.includes(i) ? ' class="num"' : ""}>${escapeHtml(h)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((row) => `<tr>${row.map((cell, i) => `<td${numeric.includes(i) ? ' class="num"' : ""}>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<p class="erp-empty">${escapeHtml(t("erp.rep.nothing"))}</p>`);
  const e = (text) => escapeHtml(String(text ?? ""));

  async function valuation() {
    const data = await crmApi("/erp/stock/reports/valuation");
    csvRows.valuation = [[t("erp.col.godown"), t("erp.col.products"), t("erp.col.value")], ...data.byGodown.map((g) => [g.name, g.products, (g.valuePaise / 100).toFixed(2)])];
    return `<div class="stat-grid erp-kpis"><div class="stat-card success"><div class="label">${e(t("erp.stock.value"))}</div><div class="value">${e(erpFmt.rupees(data.totalPaise))}</div><div class="report-note">${e(t("erp.stock.valueSub"))}</div></div></div>
      <h3 class="erp-rep-title">${e(t("erp.rep.byGodown"))}</h3>
      ${table([t("erp.col.godown"), t("erp.col.products"), t("erp.col.value")], data.byGodown.map((g) => [`${e(g.name)}${g.active ? "" : ` <span class="badge badge-neutral">${e(t("erp.godown.archived"))}</span>`}`, e(g.products), e(erpFmt.rupees(g.valuePaise))]), [1, 2])}
      <h3 class="erp-rep-title">${e(t("erp.rep.byCategory"))}</h3>
      ${table([t("erp.col.category"), t("erp.col.value")], data.byCategory.map((c) => [e(c.category || t("erp.rep.noCategory")), e(erpFmt.rupees(c.valuePaise))]), [1])}`;
  }

  async function ageing() {
    const data = await crmApi("/erp/stock/reports/ageing");
    const label = (name) => t(`erp.rep.age.${name}`);
    csvRows.ageing = [[t("erp.col.product"), t("erp.col.quantity"), t("erp.col.unit"), ...AGES.map(label), t("erp.rep.oldest")], ...data.items.map((p) => [p.name, p.quantity, p.unit, ...AGES.map((a) => p.buckets[a]), p.oldestDays])];
    return `<p class="settings-hint">${e(t("erp.rep.ageingNote"))}</p>
      <div class="stat-grid erp-kpis">${data.buckets.map((b, i) => `<div class="stat-card${i >= 3 && b.valuePaise ? " warning" : ""}"><div class="label">${e(label(b.name))}</div><div class="value">${e(erpFmt.rupees(b.valuePaise))}</div></div>`).join("")}</div>
      ${table([t("erp.col.product"), ...AGES.map(label), t("erp.rep.oldest")], data.items.map((p) => [`<b>${e(p.name)}</b> <small>${e(`${erpFmt.qty(p.quantity)} ${p.unit}`)}</small>`, ...AGES.map((a) => (p.buckets[a] ? e(erpFmt.qty(p.buckets[a])) : "—")), e(t("erp.rep.days", { n: p.oldestDays }))]), [1, 2, 3, 4, 5, 6])}`;
  }

  async function expiry() {
    const days = $("repDays")?.value || "90";
    const rows = await crmApi(`/erp/stock/reports/expiry?days=${encodeURIComponent(days)}`);
    csvRows.expiry = [[t("erp.col.product"), t("erp.col.godown"), t("erp.entry.batch"), t("erp.entry.expiry"), t("erp.col.quantity"), t("erp.col.value")], ...rows.map((b) => [b.product.name, b.godown.name, b.batchNo, b.expiry.slice(0, 10), b.quantity, (b.valuePaise / 100).toFixed(2)])];
    return `<div class="field erp-rep-filter"><label for="repDays">${e(t("erp.rep.within"))}</label>
        <select id="repDays">${[30, 60, 90, 180, 365].map((d) => `<option value="${d}"${String(d) === days ? " selected" : ""}>${e(t("erp.rep.days", { n: d }))}</option>`).join("")}</select></div>
      ${table([t("erp.col.product"), t("erp.col.godown"), t("erp.entry.batch"), t("erp.entry.expiry"), t("erp.col.quantity"), t("erp.col.value")], rows.map((b) => [
        `<b>${e(b.product.name)}</b>`, e(b.godown.name), e(b.batchNo || "—"),
        `${e(erpFmt.day(b.expiry))} ${b.daysLeft < 0 ? `<span class="badge badge-danger">${e(t("erp.rep.expired"))}</span>` : `<span class="badge ${b.daysLeft <= 30 ? "badge-warning" : "badge-neutral"}">${e(t("erp.rep.daysLeft", { n: b.daysLeft }))}</span>`}`,
        e(`${erpFmt.qty(b.quantity)} ${b.product.unit}`), e(erpFmt.rupees(b.valuePaise)),
      ]), [4, 5])}`;
  }

  async function low() {
    const rows = await crmApi("/erp/stock/reports/low");
    csvRows.low = [[t("erp.col.product"), "SKU", t("erp.col.quantity"), t("erp.col.reorder"), t("erp.rep.order"), t("erp.col.unit"), t("erp.rep.estimate")], ...rows.map((p) => [p.name, p.sku, p.quantity, p.reorderLevel, p.suggestedQty, p.unit, p.purchasePricePaise == null ? "" : ((p.suggestedQty * p.purchasePricePaise) / 100).toFixed(2)])];
    const total = rows.reduce((sum, p) => sum + (p.purchasePricePaise ? p.suggestedQty * p.purchasePricePaise : 0), 0);
    return `${rows.length ? `<p class="settings-hint">${e(t("erp.rep.lowNote", { n: rows.length, total: erpFmt.rupees(total) }))}</p>` : ""}
      ${table([t("erp.col.product"), t("erp.col.quantity"), t("erp.col.reorder"), t("erp.rep.order"), t("erp.rep.estimate")], rows.map((p) => [
        `<a href="erp-stock.html?product=${encodeURIComponent(p.id)}"><b>${e(p.name)}</b></a>${p.sku ? `<small class="erp-sub">${e(p.sku)}</small>` : ""}`,
        e(`${erpFmt.qty(p.quantity)} ${p.unit}`), e(erpFmt.qty(p.reorderLevel)), `<b>${e(`${erpFmt.qty(p.suggestedQty)} ${p.unit}`)}</b>`,
        e(p.purchasePricePaise == null ? "—" : erpFmt.rupees(p.suggestedQty * p.purchasePricePaise)),
      ]), [1, 2, 3, 4])}`;
  }

  const DRAW = { valuation, ageing, expiry, low };
  async function show(tab, force = false) {
    current = TABS.includes(tab) ? tab : "valuation";
    document.querySelectorAll("[data-rep-tab]").forEach((button) => {
      const on = button.dataset.repTab === current;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", String(on));
    });
    if (loaded[current] && !force) {
      $("repBody").innerHTML = loaded[current];
      return;
    }
    $("repBody").innerHTML = `<p class="erp-empty"><i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(t("bulkbar.loading"))}</p>`;
    try {
      loaded[current] = await DRAW[current]();
      $("repBody").innerHTML = loaded[current];
    } catch (error) {
      $("repBody").innerHTML = `<p class="erp-empty">${escapeHtml(error.status === 403 ? t(error.code === "APP_OFF" ? "erp.off.title" : "erp.stock.noAccess") : apiErrorMessage(error, t("erp.loadFailed")))}</p>`;
    }
  }

  function downloadCsv() {
    const rows = csvRows[current];
    if (!rows) return;
    const cell = (v) => (/[",\n]/.test(String(v ?? "")) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""));
    const blob = new Blob([`﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `stock-${current}-${erpFmt.indiaToday()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  document.querySelector(".report-tabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-rep-tab]");
    if (tab) show(tab.dataset.repTab);
  });
  $("repBody").addEventListener("change", (event) => {
    if (event.target.id === "repDays") show("expiry", true);
  });
  $("repCsv").addEventListener("click", downloadCsv);
  $("repRefresh").addEventListener("click", () => show(current, true));
  show(new URLSearchParams(window.location.search).get("tab") || "valuation");
})();
