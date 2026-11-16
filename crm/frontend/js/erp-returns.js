/**
 * erp-returns.js — agreem360 ERP → Sales returns (D159; docs/ERP.md section 6): goods a customer sent
 * back against a tax invoice. Find the invoice, enter what came back on each line; a credit note is
 * made (its GST taken back) and the goods come back into stock at the cost they went out at, in the
 * same batches and pieces — or stay out (damaged, kept) with the credit note alone. Owners and
 * admins record them, as the CRM's credit notes.
 * GET/POST /erp/returns, GET /erp/returns/:id, /erp/returns/invoices, /erp/returns/invoice/:id.
 */
(function erpReturns() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const { money, params } = erpBuy;
  const state = { page: 1, items: [], ctx: null, invoice: null, timer: null };
  const canReturn = isOrgManager();

  function renderList(more) {
    $("srTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.sr.col.number"))}</th><th>${escapeHtml(t("erp.dn.date"))}</th><th>${escapeHtml(t("erp.sell.customer"))}</th><th>${escapeHtml(t("erp.sr.col.invoice"))}</th><th class="num">${escapeHtml(t("erp.buy.total"))}</th><th>${escapeHtml(t("erp.sr.col.goods"))}</th></tr></thead>
          <tbody>${state.items.map((r) => `<tr data-open="${escapeHtml(r.id)}" tabindex="0">
            <td><b translate="no">${escapeHtml(r.number)}</b><small class="erp-sub" translate="no">${escapeHtml(r.creditNoteNumber)}</small></td>
            <td>${escapeHtml(erpFmt.day(r.returnDate))}</td>
            <td>${escapeHtml(r.customerName)}</td>
            <td translate="no">${escapeHtml(r.invoiceNumber)}</td>
            <td class="num">${escapeHtml(money(r.totalPaise))}</td>
            <td>${r.stockError ? `<span class="badge badge-warning">${escapeHtml(t("erp.sr.notBack"))}</span>` : r.restock ? `<span class="badge badge-success">${escapeHtml(t("erp.sr.back"))}</span>` : `<span class="badge badge-neutral">${escapeHtml(t("erp.sr.moneyOnly"))}</span>`}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("srQ").value.trim() || $("srFrom").value || $("srTo").value ? "erp.sr.noneFound" : "erp.sr.empty"))}</p>`;
    $("srMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const query = new URLSearchParams({ page: String(state.page), limit: String(LIMIT) });
    if ($("srQ").value.trim()) query.set("q", $("srQ").value.trim());
    if ($("srFrom").value) query.set("from", $("srFrom").value);
    if ($("srTo").value) query.set("to", $("srTo").value);
    try {
      const data = await crmApi(`/erp/returns?${query}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("srTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("srAdd").hidden = true;
    }
  }

  // --- a new return -------------------------------------------------------------------------------
  function invoiceHtml(data) {
    const inv = data.invoice;
    const lines = data.lines.filter((l) => l.leftQty > 0);
    if (!lines.length) return `<p class="erp-empty">${escapeHtml(t("erp.sr.allBack"))}</p>`;
    return `<p class="report-note">${escapeHtml(t("erp.sr.invoiceLine", { number: inv.number, date: erpFmt.day(inv.invoiceDate), customer: inv.billTo?.company || inv.billTo?.name || "", total: money(inv.totals.grandTotalPaise) }))}</p>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.sr.col.billed"))}</th><th class="num">${escapeHtml(t("erp.sr.col.left"))}</th><th class="num">${escapeHtml(t("erp.sr.col.back"))}</th></tr></thead>
        <tbody>${lines.map((l) => `<tr class="buy-line" data-index="${l.index}" data-stock-out="${l.stockOutQty}">
          <td class="buy-item"><b>${escapeHtml(l.name)}</b><small class="erp-sub">${escapeHtml(money(l.unitPricePaise))}/${escapeHtml(l.unit)} · ${escapeHtml(t("erp.sr.stockOut", { qty: erpFmt.qty(l.stockOutQty), unit: l.unit }))}</small>
            ${l.tracking === "serial" ? `<input type="text" data-serials class="sell-track" spellcheck="false" placeholder="${escapeHtml(t("erp.sell.serialsPh"))}" aria-label="${escapeHtml(t("erp.buy.serials"))}" />` : ""}</td>
          <td class="num" data-label="${escapeHtml(t("erp.sr.col.billed"))}">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td>
          <td class="num" data-label="${escapeHtml(t("erp.sr.col.left"))}">${escapeHtml(erpFmt.qty(l.leftQty))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.sr.col.back"))}"><input type="number" data-qty min="0" max="${l.leftQty}" step="any" inputmode="decimal" aria-label="${escapeHtml(t("erp.sr.col.back"))}" /></td>
        </tr>`).join("")}</tbody>
      </table></div>`;
  }

  async function chooseInvoice(id) {
    try {
      state.invoice = await crmApi(`/erp/returns/invoice/${encodeURIComponent(id)}`);
      $("srFind").value = state.invoice.invoice.number;
      $("srInvoice").innerHTML = invoiceHtml(state.invoice);
      const anyOut = state.invoice.lines.some((l) => l.stockOutQty > 0);
      $("srRestock").checked = anyOut;
      $("srRestock").disabled = !anyOut;
      $("srGodownField").hidden = !anyOut;
      $("srInvoice").querySelector("[data-qty]")?.focus();
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }

  erpBuy.suggest($("srFind"), $("srFindList"), {
    search: async (q) => (await crmApi(`/erp/returns/invoices?q=${encodeURIComponent(q)}`)).map((i) => ({
      id: i.id, html: `<b translate="no">${escapeHtml(i.number)}</b> <small>${escapeHtml([i.customer, erpFmt.day(i.date), money(i.totalPaise), i.orderNumber].filter(Boolean).join(" · "))}</small>`,
    })),
    pick: (id) => chooseInvoice(id),
  });

  async function openForm(invoiceId = "") {
    try {
      state.ctx = await erpSell.context();
    } catch (error) {
      showToast(erpBuy.blockedText(error), "error");
      return;
    }
    state.invoice = null;
    $("srFind").value = "";
    $("srInvoice").innerHTML = `<p class="settings-hint">${escapeHtml(t("erp.sr.findFirst"))}</p>`;
    $("srGodown").innerHTML = `<option value="">${escapeHtml(t("erp.sr.sameGodown"))}</option>${erpBuy.godownOptions(state.ctx.godowns)}`;
    $("srRestock").checked = true;
    $("srRestock").disabled = false;
    $("srGodownField").hidden = false;
    $("srReason").value = "";
    $("srError").hidden = true;
    $("srModal").classList.add("open");
    if (invoiceId) await chooseInvoice(invoiceId);
    else $("srFind").focus();
  }
  const closeForm = () => $("srModal").classList.remove("open");
  $("srRestock").addEventListener("change", () => { $("srGodownField").hidden = !$("srRestock").checked; });

  $("srForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const lines = [...$("srInvoice").querySelectorAll("tr[data-index]")].map((row) => {
      const serials = (row.querySelector("[data-serials]")?.value || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      return { index: Number(row.dataset.index), quantity: Number(row.querySelector("[data-qty]").value || 0), ...(serials.length && { serials }) };
    }).filter((l) => l.quantity > 0);
    const problem = !state.invoice ? "erp.sr.findFirst" : !lines.length ? "erp.sr.qtyNeeded" : "";
    if (problem) {
      $("srError").textContent = t(problem);
      $("srError").hidden = false;
      return;
    }
    $("srSave").disabled = true;
    try {
      const result = await crmApi("/erp/returns", jsonRequest("POST", {
        invoiceId: state.invoice.invoice.id, lines, restock: $("srRestock").checked, ...($("srRestock").checked && $("srGodown").value && { godownId: $("srGodown").value }),
        reason: $("srReason").value.trim(),
      }));
      closeForm();
      showToast(t("erp.sr.made", { number: result.salesReturn.number, note: result.creditNote.number, total: money(result.salesReturn.totalPaise) }), "success");
      for (const warning of result.warnings || []) showToast(warning.message, "warning");
      await load();
      openWindow(result.salesReturn.id);
    } catch (error) {
      $("srError").textContent = apiErrorMessage(error, t("erp.sr.failed"));
      $("srError").hidden = false;
    } finally {
      $("srSave").disabled = false;
    }
  });

  // --- a return's window -----------------------------------------------------------------------------
  async function openWindow(id) {
    try {
      const r = await crmApi(`/erp/returns/${encodeURIComponent(id)}`);
      $("srWinTitle").textContent = `${r.number} · ${r.customerName}`;
      $("srWinFacts").textContent = [erpFmt.day(r.returnDate), t("erp.sr.noteLine", { note: r.creditNoteNumber, invoice: r.invoiceNumber }), money(r.totalPaise)].join(" · ");
      $("srWinBody").innerHTML = `
        <div class="erp-item-actions">
          ${r.creditNoteId ? `<button class="btn btn-outline btn-sm" type="button" data-pdf="${escapeHtml(r.creditNoteId)}" data-number="${escapeHtml(r.creditNoteNumber)}"><i class="fa-solid fa-file-pdf"></i> ${escapeHtml(t("erp.sr.notePdf"))}</button>` : ""}
          ${r.orderId ? `<a class="btn btn-outline btn-sm" href="Orders.html?id=${encodeURIComponent(r.orderId)}">${escapeHtml(t("erp.dc.openOrder", { number: r.orderNumber }))}</a>` : ""}
        </div>
        ${r.stockError ? `<p class="erp-missing">${escapeHtml(t("erp.sr.stockError", { reason: r.stockError }))}</p>` : ""}
        <div class="report-table"><table>
          <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.sr.col.back"))}</th><th class="num">${escapeHtml(t("erp.sr.col.restocked"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th></tr></thead>
          <tbody>${r.lines.map((l) => `<tr><td><b>${escapeHtml(l.name)}</b></td><td class="num">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td><td class="num">${l.restocked ? escapeHtml(erpFmt.qty(l.restocked)) : "—"}</td><td class="num">${l.valuePaise ? escapeHtml(money(l.valuePaise)) : "—"}</td></tr>`).join("")}</tbody>
        </table></div>
        <p class="report-note">${escapeHtml(r.restock ? t("erp.sr.restockNote", { godown: r.godownName || t("erp.sr.sameGodown") }) : t("erp.sr.moneyNote"))}</p>
        ${r.reason ? `<h4 class="erp-item-h">${escapeHtml(t("erp.dn.reason"))}</h4><p class="buy-text">${escapeHtml(r.reason)}</p>` : ""}`;
      $("srWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => $("srWin").classList.remove("open");
  $("srWinBody").addEventListener("click", (event) => {
    const button = event.target.closest("[data-pdf]");
    if (!button) return;
    crmDownload(`/erp/invoices/${encodeURIComponent(button.dataset.pdf)}/pdf`, `${button.dataset.number.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`).catch((error) => showToast(apiErrorMessage(error, t("erp.loadFailed")), "error"));
  });

  // --- the page --------------------------------------------------------------------------------------
  for (const overlay of [$("srModal"), $("srWin")]) {
    const close = overlay.id === "srModal" ? closeForm : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("srTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("srTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("srQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  for (const id of ["srFrom", "srTo"]) $(id).addEventListener("change", () => load());
  $("srMore").addEventListener("click", () => load({ more: true }));
  $("srAdd").addEventListener("click", () => openForm());
  $("srAdd").hidden = !canReturn;

  crmI18n.ready.then(async () => {
    await load();
    if (params.get("id")) openWindow(params.get("id"));
    else if (canReturn && (params.get("new") || params.get("invoice"))) openForm(params.get("invoice") || "");
  });
})();
