/**
 * erp-grn.js — agreem360 ERP → Goods received (D158; docs/ERP.md section 5): goods that came from a
 * supplier into a godown, against a purchase order (what is still to come on each line, in parts) or
 * without one; each line goes into the stock ledger at its rate before GST, with its batch and expiry
 * or serial numbers. A receipt not on a bill can be cancelled while its goods are still in stock.
 * GET/POST /erp/goods-receipts, GET /erp/goods-receipts/:id, POST …/cancel.
 */
(function erpGrn() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const state = { page: 1, items: [], ctx: null, mode: "order", order: null, products: new Map(), supplier: null, open: null, timer: null };
  const { money, may } = erpBuy;

  function renderList(more) {
    $("grnTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.grn.col.number"))}</th><th>${escapeHtml(t("erp.grn.date"))}</th><th>${escapeHtml(t("erp.buy.supplier"))}</th><th>${escapeHtml(t("erp.grn.order"))}</th><th>${escapeHtml(t("erp.col.godown"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
          <tbody>${state.items.map((r) => `<tr data-open="${escapeHtml(r.id)}" tabindex="0"${r.status === "cancelled" ? ' class="is-undone"' : ""}>
            <td><b translate="no">${escapeHtml(r.number)}</b>${r.supplierChallan ? `<small class="erp-sub">${escapeHtml(t("erp.grn.challanShort", { no: r.supplierChallan }))}</small>` : ""}</td>
            <td>${escapeHtml(erpFmt.day(r.receivedAt))}</td>
            <td>${escapeHtml(r.supplier.name || "")}</td>
            <td translate="no">${escapeHtml(r.purchaseOrderNumber || "—")}</td>
            <td>${escapeHtml(r.godownName)}</td>
            <td class="num">${escapeHtml(money(r.valuePaise))}</td>
            <td>${erpBuy.badge("grn", r.status)}${r.billId ? ` <span class="badge badge-neutral">${escapeHtml(t("erp.grn.billed"))}</span>` : r.status === "received" ? ` <span class="badge badge-warning">${escapeHtml(t("erp.grn.toBill"))}</span>` : ""}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("grnQ").value.trim() || $("grnStatus").value || $("grnFrom").value ? "erp.grn.noneFound" : "erp.grn.empty"))}</p>`;
    $("grnMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const params = new URLSearchParams({ page: String(state.page), limit: String(LIMIT) });
    const status = $("grnStatus").value;
    if (status === "unbilled") params.set("unbilled", "true");
    else if (status) params.set("status", status);
    if ($("grnQ").value.trim()) params.set("q", $("grnQ").value.trim());
    if ($("grnFrom").value) params.set("from", $("grnFrom").value);
    if ($("grnTo").value) params.set("to", $("grnTo").value);
    try {
      const data = await crmApi(`/erp/goods-receipts?${params}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("grnTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("grnAdd").hidden = true;
    }
  }

  // --- receiving -----------------------------------------------------------------------------------------
  let freeLines = null;

  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll("[data-grn-mode]").forEach((tab) => {
      const on = tab.dataset.grnMode === mode;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", String(on));
    });
    $("grnOrderField").hidden = mode !== "order";
    $("grnSupplierField").hidden = mode !== "free";
    if (mode === "order") renderOrderLines();
    else {
      freeLines = erpBuy.lineEditor($("grnLines"), { mode: "grn", stock: () => true });
      $("grnSupplier").focus();
    }
  }

  // What is still to come on each line of the order, with a box for what came now.
  function renderOrderLines() {
    const order = state.order;
    if (!order) {
      $("grnLines").innerHTML = `<p class="erp-empty">${escapeHtml(t(state.orders?.length ? "erp.grn.chooseOrder" : "erp.grn.noOrders"))}</p>`;
      return;
    }
    const lines = order.items.filter((l) => l.productId && l.leftQty > 0);
    if (!lines.length) {
      $("grnLines").innerHTML = `<p class="erp-empty">${escapeHtml(t("erp.grn.allCame"))}</p>`;
      return;
    }
    $("grnLines").innerHTML = `<div class="report-table buy-lines"><table>
      <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.po.col.ordered"))}</th><th class="num">${escapeHtml(t("erp.po.col.left"))}</th><th class="num">${escapeHtml(t("erp.grn.col.now"))}</th><th>${escapeHtml(t("erp.grn.col.batch"))}</th></tr></thead>
      <tbody>${lines.map((l) => {
        const tracking = state.products.get(String(l.productId))?.tracking || "none";
        return `<tr class="buy-line" data-line="${escapeHtml(l.id)}">
          <td class="buy-item"><b>${escapeHtml(l.name)}</b><small class="erp-sub">${escapeHtml(money(l.quantity ? l.taxablePaise / l.quantity : l.unitPricePaise))}/${escapeHtml(l.unit)}</small></td>
          <td class="num" data-label="${escapeHtml(t("erp.po.col.ordered"))}">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td>
          <td class="num" data-label="${escapeHtml(t("erp.po.col.left"))}">${escapeHtml(erpFmt.qty(l.leftQty))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.grn.col.now"))}"><input type="number" data-qty min="0" max="${l.leftQty}" step="any" inputmode="decimal" value="${l.leftQty}" aria-label="${escapeHtml(t("erp.grn.col.now"))}" /></td>
          <td data-label="${escapeHtml(t("erp.grn.col.batch"))}">${tracking === "batch" ? `<div class="buy-extra"><input type="text" data-batch maxlength="40" placeholder="${escapeHtml(t("erp.entry.batch"))}" aria-label="${escapeHtml(t("erp.entry.batch"))}" /><input type="date" data-expiry aria-label="${escapeHtml(t("erp.entry.expiry"))}" /></div>`
            : tracking === "serial" ? `<input type="text" data-serials spellcheck="false" placeholder="${escapeHtml(t("erp.buy.serials"))}" aria-label="${escapeHtml(t("erp.buy.serials"))}" />` : "—"}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>
    <p class="settings-hint">${escapeHtml(t("erp.grn.partHint"))}</p>`;
  }

  async function chooseOrder(id) {
    state.order = null;
    if (id) {
      try {
        state.order = await crmApi(`/erp/purchase-orders/${encodeURIComponent(id)}`);
        state.products = await erpBuy.productsOf(state.order.items.map((l) => l.productId));
        if (state.order.godownId) $("grnGodown").value = state.order.godownId;
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
      }
    }
    renderOrderLines();
  }

  async function openForm({ orderId = "" } = {}) {
    try {
      state.ctx = await erpBuy.context();
      state.orders = (await crmApi("/erp/purchase-orders?status=pending&limit=100")).items;
    } catch (error) {
      showToast(erpBuy.blockedText(error), "error");
      return;
    }
    $("grnOrder").innerHTML = `<option value="">${escapeHtml(t("erp.grn.orderPick"))}</option>${state.orders.map((o) => erpBuy.opt(o.id, `${o.number} · ${o.supplierName} · ${erpFmt.day(o.orderDate)}`, String(o.id) === String(orderId))).join("")}`;
    if (orderId && !state.orders.some((o) => String(o.id) === String(orderId))) showToast(t("erp.grn.orderNotOpen"), "warning");
    $("grnGodown").innerHTML = erpBuy.godownOptions(state.ctx.godowns, state.ctx.godowns.find((g) => g.isDefault)?.id);
    $("grnDate").value = erpFmt.indiaToday();
    $("grnDate").max = erpFmt.indiaToday();
    $("grnChallan").value = "";
    $("grnNotes").value = "";
    $("grnSupplier").value = "";
    $("grnSupplierHint").textContent = "";
    state.supplier = null;
    $("grnError").hidden = true;
    $("grnModal").classList.add("open");
    setMode(state.orders.length || orderId ? "order" : "free");
    if (state.mode === "order") await chooseOrder($("grnOrder").value);
  }
  const closeForm = () => $("grnModal").classList.remove("open");

  erpBuy.supplierPicker($("grnSupplier"), $("grnSupplierList"), (supplier) => {
    state.supplier = supplier;
    $("grnSupplierHint").textContent = [supplier.city, supplier.gstin].filter(Boolean).join(" · ");
    freeLines?.focusPicker();
  });

  function bodyOf() {
    const common = {
      godownId: $("grnGodown").value || undefined, receivedOn: $("grnDate").value || undefined, supplierChallan: $("grnChallan").value.trim(), notes: $("grnNotes").value.trim(),
    };
    if (state.mode === "free") return { ...common, supplierId: state.supplier?.id, items: freeLines.payload() };
    const items = [...$("grnLines").querySelectorAll("tr[data-line]")].map((row) => {
      const serials = (row.querySelector("[data-serials]")?.value || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const batchNo = row.querySelector("[data-batch]")?.value.trim();
      const expiry = row.querySelector("[data-expiry]")?.value;
      return {
        poLineId: row.dataset.line, quantity: Number(row.querySelector("[data-qty]").value),
        ...(batchNo && { batchNo }), ...(expiry && { expiry: `${expiry}T00:00:00+05:30` }), ...(serials.length && { serials }),
      };
    }).filter((line) => line.quantity > 0);
    return { ...common, purchaseOrderId: state.order?.id, items };
  }

  $("grnForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = bodyOf();
    const problem = state.mode === "order" && !body.purchaseOrderId ? "erp.grn.chooseOrder" : state.mode === "free" && !body.supplierId ? "erp.buy.chooseSupplier" : !body.items.length ? "erp.grn.nothing" : "";
    if (problem) {
      $("grnError").textContent = t(problem);
      $("grnError").hidden = false;
      return;
    }
    $("grnSave").disabled = true;
    try {
      const receipt = await crmApi("/erp/goods-receipts", jsonRequest("POST", Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))));
      closeForm();
      showToast(t("erp.grn.made", { number: receipt.number, value: money(receipt.valuePaise) }), "success");
      await load();
      openWindow(receipt.id);
    } catch (error) {
      $("grnError").textContent = apiErrorMessage(error, t("erp.grn.failed"));
      $("grnError").hidden = false;
    } finally {
      $("grnSave").disabled = false;
    }
  });

  // --- a receipt's window -------------------------------------------------------------------------------
  function windowHtml(r) {
    return `
      <div class="erp-item-actions">
        ${r.status === "received" && !r.billId && may("create") ? `<a class="btn btn-primary btn-sm" href="erp-bills.html?new=bill&receipt=${encodeURIComponent(r.id)}"><i class="fa-solid fa-file-invoice-dollar"></i> ${escapeHtml(t("erp.grn.makeBill"))}</a>` : ""}
        ${r.bill ? `<a class="btn btn-outline btn-sm" href="erp-bills.html?id=${encodeURIComponent(r.bill.id)}">${escapeHtml(t("erp.grn.openBill", { number: r.bill.number }))}</a>` : ""}
        ${r.purchaseOrderId ? `<a class="btn btn-outline btn-sm" href="erp-purchase-orders.html?id=${encodeURIComponent(r.purchaseOrderId)}">${escapeHtml(t("erp.grn.openOrder", { number: r.purchaseOrderNumber }))}</a>` : ""}
        ${r.status === "received" && !r.billId && may("delete") ? `<button class="btn btn-outline btn-sm" type="button" data-cancel>${escapeHtml(t("erp.grn.cancel"))}</button>` : ""}
      </div>
      ${r.status === "cancelled" ? `<p class="erp-missing">${escapeHtml(t("erp.grn.cancelledNote", { date: erpFmt.day(r.cancelledAt), reason: r.cancelReason || "—" }))}</p>` : ""}
      <div class="report-table"><table>
        <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.buy.col.rate"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th><th>${escapeHtml(t("erp.grn.col.batch"))}</th></tr></thead>
        <tbody>${r.items.map((l) => `<tr>
          <td><b>${escapeHtml(l.name)}</b></td>
          <td class="num">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td>
          <td class="num">${escapeHtml(money(l.unitPricePaise))}</td>
          <td class="num">${escapeHtml(money(l.taxablePaise))}</td>
          <td>${escapeHtml([l.batchNo, l.expiry ? erpFmt.day(l.expiry) : "", (l.serials || []).join(", ")].filter(Boolean).join(" · ") || "—")}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      <p class="report-note">${escapeHtml(t("erp.grn.valueNote"))}</p>
      ${r.notes ? `<h4 class="erp-item-h">${escapeHtml(t("erp.sup.notes"))}</h4><p class="buy-text">${escapeHtml(r.notes)}</p>` : ""}`;
  }

  async function openWindow(id) {
    try {
      const receipt = await crmApi(`/erp/goods-receipts/${encodeURIComponent(id)}`);
      state.open = receipt;
      $("grnWinTitle").textContent = `${receipt.number} · ${receipt.supplier.name}`;
      $("grnWinFacts").innerHTML = [
        escapeHtml(t("erp.grn.facts", { date: erpFmt.day(receipt.receivedAt), godown: receipt.godownName, value: money(receipt.valuePaise) })),
        receipt.supplierChallan ? escapeHtml(t("erp.grn.challanShort", { no: receipt.supplierChallan })) : "",
        erpBuy.badge("grn", receipt.status),
      ].filter(Boolean).join(" · ");
      $("grnWinBody").innerHTML = windowHtml(receipt);
      $("grnWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("grnWin").classList.remove("open");
    state.open = null;
  };

  $("grnWinBody").addEventListener("click", async (event) => {
    if (!event.target.closest("[data-cancel]") || !state.open) return;
    const reason = window.prompt(t("erp.grn.cancelAsk", { number: state.open.number }), "");
    if (reason === null) return;
    try {
      await crmApi(`/erp/goods-receipts/${encodeURIComponent(state.open.id)}/cancel`, jsonRequest("POST", { reason: reason.trim() }));
      showToast(t("erp.grn.cancelledDone", { number: state.open.number }), "success");
      await load();
      openWindow(state.open.id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.grn.failed")), "error");
    }
  });

  // --- the page --------------------------------------------------------------------------------------------
  for (const overlay of [$("grnModal"), $("grnWin")]) {
    const close = overlay.id === "grnModal" ? closeForm : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
      const tab = event.target.closest("[data-grn-mode]");
      if (tab) setMode(tab.dataset.grnMode);
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("grnOrder").addEventListener("change", () => chooseOrder($("grnOrder").value));
  $("grnTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("grnTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("grnQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  for (const id of ["grnStatus", "grnFrom", "grnTo"]) $(id).addEventListener("change", () => load());
  $("grnMore").addEventListener("click", () => load({ more: true }));
  $("grnAdd").addEventListener("click", () => openForm());
  $("grnAdd").hidden = !may("create");

  crmI18n.ready.then(async () => {
    await load();
    if (erpBuy.params.get("id")) openWindow(erpBuy.params.get("id"));
    else if ((erpBuy.params.get("order") || erpBuy.params.get("new")) && may("create")) openForm({ orderId: erpBuy.params.get("order") || "" });
  });
})();
