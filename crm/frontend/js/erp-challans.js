/**
 * erp-challans.js — agreem360 ERP → Delivery challans (D159; docs/ERP.md section 6): goods that
 * leave a godown without a tax invoice — sent ahead of the bill, on approval, for job work, or for
 * another reason (GST Rule 55). Its window: what is still out, what came back (back into stock, in
 * the same batches and pieces), and what the customer keeps made into an order with its tax invoice;
 * the PDF to go with the goods; cancel while nothing came back.
 * GET/POST /erp/challans, GET /erp/challans/:id (+ /pdf), POST …/return, …/invoice, …/cancel.
 */
(function erpChallans() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const { money, may, params } = erpBuy;
  const state = { page: 1, items: [], ctx: null, customer: null, open: null, timer: null };
  const OPEN = ["open", "partly_returned"];
  const STATUS_CLASS = { open: "badge-warning", partly_returned: "badge-info", returned: "badge-neutral", invoiced: "badge-success", cancelled: "badge-danger" };
  const statusBadge = (s) => `<span class="badge ${STATUS_CLASS[s] || "badge-neutral"}">${escapeHtml(t(`erp.dc.status.${s}`))}</span>`;
  let lines = null;

  function renderList(more) {
    $("dcTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.dc.col.number"))}</th><th>${escapeHtml(t("erp.dn.date"))}</th><th>${escapeHtml(t("erp.dc.col.party"))}</th><th>${escapeHtml(t("erp.dc.purpose"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
          <tbody>${state.items.map((c) => `<tr data-open="${escapeHtml(c.id)}" tabindex="0"${c.status === "cancelled" ? ' class="is-undone"' : ""}>
            <td><b translate="no">${escapeHtml(c.number)}</b>${c.orderNumber ? `<small class="erp-sub" translate="no">${escapeHtml(c.orderNumber)}</small>` : ""}</td>
            <td>${escapeHtml(erpFmt.day(c.challanDate))}</td>
            <td>${escapeHtml(c.party.company || c.party.name || "")}${c.party.city ? `<small class="erp-sub">${escapeHtml(c.party.city)}</small>` : ""}</td>
            <td>${escapeHtml(t(`erp.dc.purpose.${c.purpose}`))}</td>
            <td class="num">${escapeHtml(money(c.valuePaise))}</td>
            <td>${statusBadge(c.status)}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("dcQ").value.trim() || $("dcStatus").value !== "out" || $("dcPurposeFilter").value ? "erp.dc.noneFound" : "erp.dc.empty"))}</p>`;
    $("dcMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const query = new URLSearchParams({ page: String(state.page), limit: String(LIMIT) });
    if ($("dcStatus").value) query.set("status", $("dcStatus").value);
    if ($("dcPurposeFilter").value) query.set("purpose", $("dcPurposeFilter").value);
    if ($("dcQ").value.trim()) query.set("q", $("dcQ").value.trim());
    try {
      const data = await crmApi(`/erp/challans?${query}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("dcTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("dcAdd").hidden = true;
    }
  }

  // --- a new challan --------------------------------------------------------------------------------
  function setCustomer(customer) {
    state.customer = customer;
    $("dcName").value = customer ? customer.company || customer.name : $("dcName").value;
    $("dcCity").value = customer?.city || $("dcCity").value;
    $("dcCustomerHint").textContent = customer ? [customer.gstin, customer.priceListName && t("erp.sell.onList", { name: customer.priceListName })].filter(Boolean).join(" · ") : "";
    lines?.reprice({ fromList: true });
  }

  async function openForm() {
    try {
      state.ctx = await erpSell.context();
    } catch (error) {
      showToast(erpBuy.blockedText(error), "error");
      return;
    }
    state.customer = null;
    for (const id of ["dcCustomer", "dcName", "dcCity", "dcTransporter", "dcVehicle", "dcLr", "dcNotes"]) $(id).value = "";
    $("dcCustomerHint").textContent = "";
    $("dcPurpose").value = "supply";
    $("dcGodown").innerHTML = erpBuy.godownOptions(state.ctx.godowns, state.ctx.godowns.find((g) => g.isDefault)?.id);
    $("dcDate").value = erpFmt.indiaToday();
    $("dcDate").max = erpFmt.indiaToday();
    $("dcError").hidden = true;
    lines = erpSell.lineEditor($("dcLines"), {
      mode: "challan", listId: () => state.customer?.priceListId || "",
      onChange: (sums) => { $("dcValue").textContent = sums.taxable ? t("erp.dc.valueLine", { value: money(sums.taxable) }) : ""; },
    });
    $("dcModal").classList.add("open");
    $("dcCustomer").focus();
  }
  const closeForm = () => $("dcModal").classList.remove("open");
  erpSell.customerPicker($("dcCustomer"), $("dcCustomerList"), setCustomer);

  $("dcForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const items = lines.payload();
    const name = $("dcName").value.trim();
    const problem = !state.customer && !name ? "erp.dc.whoNeeded" : !items.length ? "erp.buy.addLines" : "";
    if (problem) {
      $("dcError").textContent = t(problem);
      $("dcError").hidden = false;
      return;
    }
    $("dcSave").disabled = true;
    try {
      const transport = { transporter: $("dcTransporter").value.trim(), vehicleNumber: $("dcVehicle").value.trim(), lrNumber: $("dcLr").value.trim() };
      const challan = await crmApi("/erp/challans", jsonRequest("POST", {
        ...(state.customer && { contactId: state.customer.id }), party: { name, city: $("dcCity").value.trim() }, purpose: $("dcPurpose").value,
        godownId: $("dcGodown").value || undefined, challanDate: $("dcDate").value || undefined, items, transport, notes: $("dcNotes").value.trim(),
      }));
      closeForm();
      showToast(t("erp.dc.made", { number: challan.number }), "success");
      await load();
      openWindow(challan.id);
    } catch (error) {
      $("dcError").textContent = apiErrorMessage(error, t("erp.dc.failed"));
      $("dcError").hidden = false;
    } finally {
      $("dcSave").disabled = false;
    }
  });

  // --- a challan's window --------------------------------------------------------------------------
  function windowHtml(c) {
    const open = OPEN.includes(c.status);
    const sale = ["supply", "approval"].includes(c.purpose);
    const out = c.items.some((l) => l.outQty > 0);
    return `
      <div class="erp-item-actions">
        ${open && out && may("create") ? `<button class="btn btn-primary btn-sm" type="button" data-back><i class="fa-solid fa-arrow-rotate-left"></i> ${escapeHtml(t("erp.dc.back"))}</button>` : ""}
        ${open && out && sale && may("create") ? `<button class="btn btn-outline btn-sm" type="button" data-invoice><i class="fa-solid fa-file-invoice"></i> ${escapeHtml(t("erp.dc.invoice"))}</button>` : ""}
        <button class="btn btn-outline btn-sm" type="button" data-pdf><i class="fa-solid fa-file-pdf"></i> ${escapeHtml(t("erp.po.pdf"))}</button>
        ${c.orderId ? `<a class="btn btn-outline btn-sm" href="Orders.html?id=${encodeURIComponent(c.orderId)}">${escapeHtml(t("erp.dc.openOrder", { number: c.orderNumber }))}</a>` : ""}
        ${c.status === "open" && !c.items.some((l) => l.returnedQty || l.invoicedQty) && may("delete", "sales") ? `<button class="btn btn-outline btn-sm" type="button" data-cancel>${escapeHtml(t("erp.dc.cancel"))}</button>` : ""}
      </div>
      ${c.status === "cancelled" ? `<p class="erp-missing">${escapeHtml(t("erp.grn.cancelledNote", { date: erpFmt.day(c.cancelledAt), reason: c.cancelReason || "—" }))}</p>` : ""}
      ${c.status === "invoiced" && c.invoice ? `<p class="erp-missing">${escapeHtml(t("erp.dc.invoicedNote", { invoice: c.invoice.number, order: c.orderNumber }))}</p>` : ""}
      <form id="dcBackForm" novalidate>
        <div class="report-table buy-lines"><table>
          <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.dc.col.sent"))}</th><th class="num">${escapeHtml(t("erp.dc.col.back"))}</th><th class="num">${escapeHtml(t("erp.dc.col.invoiced"))}</th><th class="num">${escapeHtml(t("erp.dc.col.out"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th><th class="dc-back-col" hidden>${escapeHtml(t("erp.dc.col.cameBack"))}</th></tr></thead>
          <tbody>${c.items.map((l) => `<tr class="buy-line" data-line="${escapeHtml(l.id)}">
            <td class="buy-item"><b>${escapeHtml(l.name)}</b>${l.hsnSac ? `<small class="erp-sub">${escapeHtml(t("erp.buy.hsnShort", { code: l.hsnSac }))}</small>` : ""}</td>
            <td class="num" data-label="${escapeHtml(t("erp.dc.col.sent"))}">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td>
            <td class="num" data-label="${escapeHtml(t("erp.dc.col.back"))}">${l.returnedQty ? escapeHtml(erpFmt.qty(l.returnedQty)) : "—"}</td>
            <td class="num" data-label="${escapeHtml(t("erp.dc.col.invoiced"))}">${l.invoicedQty ? escapeHtml(erpFmt.qty(l.invoicedQty)) : "—"}</td>
            <td class="num${l.outQty > 0 ? " is-out" : ""}" data-label="${escapeHtml(t("erp.dc.col.out"))}">${escapeHtml(erpFmt.qty(l.outQty))}</td>
            <td class="num" data-label="${escapeHtml(t("erp.col.value"))}">${escapeHtml(money(l.taxablePaise))}</td>
            <td class="dc-back-col" data-label="${escapeHtml(t("erp.dc.col.cameBack"))}" hidden>${l.outQty > 0 ? `<input type="number" data-back-qty min="0" max="${l.outQty}" step="any" inputmode="decimal" value="" aria-label="${escapeHtml(t("erp.dc.col.cameBack"))}" />
              <input type="text" data-back-serials spellcheck="false" placeholder="${escapeHtml(t("erp.sell.serialsPh"))}" aria-label="${escapeHtml(t("erp.buy.serials"))}" class="sell-track" />` : "—"}</td>
          </tr>`).join("")}</tbody>
        </table></div>
        <div class="data-actions dc-back-save" hidden>
          <button class="btn btn-outline btn-sm" type="button" data-back-cancel>${escapeHtml(t("common.cancel"))}</button>
          <button class="btn btn-primary btn-sm" type="submit">${escapeHtml(t("erp.dc.backSave"))}</button>
        </div>
      </form>
      <p class="report-note">${escapeHtml(t("erp.dc.valueNote"))}</p>
      <h4 class="erp-item-h">${escapeHtml(t("erp.sup.details"))}</h4>
      <dl class="buy-facts">
        <dt>${escapeHtml(t("erp.dc.col.party"))}</dt><dd>${escapeHtml([c.party.company || c.party.name, c.party.gstin, [c.party.address, c.party.city].filter(Boolean).join(", ")].filter(Boolean).join(" · ") || "—")}</dd>
        <dt>${escapeHtml(t("erp.sell.godown"))}</dt><dd>${escapeHtml(c.godownName || "—")}</dd>
        <dt>${escapeHtml(t("erp.dc.transport"))}</dt><dd>${escapeHtml([c.transport.transporter, c.transport.vehicleNumber, c.transport.lrNumber && t("erp.dc.lrShort", { lr: c.transport.lrNumber })].filter(Boolean).join(" · ") || "—")}</dd>
        ${c.notes ? `<dt>${escapeHtml(t("erp.sup.notes"))}</dt><dd>${escapeHtml(c.notes)}</dd>` : ""}
      </dl>`;
  }

  async function openWindow(id) {
    try {
      const c = await crmApi(`/erp/challans/${encodeURIComponent(id)}`);
      state.open = c;
      $("dcWinTitle").textContent = `${c.number} · ${c.party.company || c.party.name || ""}`;
      $("dcWinFacts").innerHTML = [escapeHtml(erpFmt.day(c.challanDate)), escapeHtml(t(`erp.dc.purpose.${c.purpose}`)), escapeHtml(money(c.valuePaise)), statusBadge(c.status)].join(" · ");
      $("dcWinBody").innerHTML = windowHtml(c);
      $("dcWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("dcWin").classList.remove("open");
    state.open = null;
  };
  const showBack = (on) => {
    $("dcWinBody").querySelectorAll(".dc-back-col").forEach((cell) => { cell.hidden = !on; });
    $("dcWinBody").querySelector(".dc-back-save").hidden = !on;
    if (on) $("dcWinBody").querySelector("[data-back-qty]")?.focus();
  };

  $("dcWinBody").addEventListener("click", async (event) => {
    const c = state.open;
    if (!c) return;
    if (event.target.closest("[data-back]")) showBack(true);
    else if (event.target.closest("[data-back-cancel]")) showBack(false);
    else if (event.target.closest("[data-pdf]")) {
      crmDownload(`/erp/challans/${encodeURIComponent(c.id)}/pdf`, `${c.number.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`).catch((error) => showToast(apiErrorMessage(error, t("erp.loadFailed")), "error"));
    } else if (event.target.closest("[data-invoice]")) {
      if (!window.confirm(t("erp.dc.invoiceAsk", { number: c.number }))) return;
      try {
        const result = await crmApi(`/erp/challans/${encodeURIComponent(c.id)}/invoice`, jsonRequest("POST", {}));
        showToast(result.invoice ? t("erp.dc.invoicedDone", { invoice: result.invoice.number, order: result.order.number }) : t("erp.sell.noInvoice", { reason: result.invoiceError }), result.invoice ? "success" : "warning");
        await load();
        openWindow(c.id);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.dc.failed")), "error");
      }
    } else if (event.target.closest("[data-cancel]")) {
      const reason = window.prompt(t("erp.dc.cancelAsk", { number: c.number }), "");
      if (reason === null) return;
      try {
        await crmApi(`/erp/challans/${encodeURIComponent(c.id)}/cancel`, jsonRequest("POST", { reason: reason.trim() }));
        showToast(t("erp.dc.cancelledDone", { number: c.number }), "success");
        await load();
        openWindow(c.id);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.dc.failed")), "error");
      }
    }
  });
  $("dcWinBody").addEventListener("submit", async (event) => {
    if (event.target.id !== "dcBackForm" || !state.open) return;
    event.preventDefault();
    const items = [...event.target.querySelectorAll("tr[data-line]")].map((row) => {
      const quantity = Number(row.querySelector("[data-back-qty]")?.value || 0);
      const serials = (row.querySelector("[data-back-serials]")?.value || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      return { lineId: row.dataset.line, quantity, ...(serials.length && { serials }) };
    }).filter((item) => item.quantity > 0);
    if (!items.length) {
      showToast(t("erp.dc.backNeeded"), "warning");
      return;
    }
    try {
      await crmApi(`/erp/challans/${encodeURIComponent(state.open.id)}/return`, jsonRequest("POST", { items }));
      showToast(t("erp.dc.backDone", { number: state.open.number }), "success");
      await load();
      openWindow(state.open.id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.dc.failed")), "error");
    }
  });

  // --- the page -------------------------------------------------------------------------------------
  for (const overlay of [$("dcModal"), $("dcWin")]) {
    const close = overlay.id === "dcModal" ? closeForm : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("dcTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("dcTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("dcQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  for (const id of ["dcStatus", "dcPurposeFilter"]) $(id).addEventListener("change", () => load());
  $("dcMore").addEventListener("click", () => load({ more: true }));
  $("dcAdd").addEventListener("click", openForm);
  $("dcAdd").hidden = !may("create");

  crmI18n.ready.then(async () => {
    await load();
    if (params.get("id")) openWindow(params.get("id"));
    else if (params.get("new") && may("create")) openForm();
  });
})();
