/**
 * erp-purchase-orders.js — agreem360 ERP → Purchase orders (D158; docs/ERP.md section 5): what the
 * company asks its suppliers for, at agreed rates with GST as they will charge it; sent as a PDF link
 * on WhatsApp from the person's own phone; goods received against it in parts (erp-grn.html) and its
 * bill (erp-bills.html). An order nothing came against can still be changed or cancelled; one part
 * received is closed when the rest will not come.
 * GET/POST /erp/purchase-orders, GET/PATCH /erp/purchase-orders/:id, POST …/send, …/cancel, GET …/pdf.
 */
(function erpPurchaseOrders() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const state = { page: 1, items: [], ctx: null, supplier: null, editing: null, open: null, timer: null };
  const { money, may } = erpBuy;
  const OPEN = ["open", "sent", "partly_received"];

  function renderList(more) {
    $("poTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.po.col.number"))}</th><th>${escapeHtml(t("erp.buy.supplier"))}</th><th>${escapeHtml(t("erp.po.date"))}</th><th>${escapeHtml(t("erp.po.expected"))}</th><th class="num">${escapeHtml(t("erp.buy.total"))}</th><th class="num">${escapeHtml(t("erp.po.col.received"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
          <tbody>${state.items.map((o) => `<tr data-open="${escapeHtml(o.id)}" tabindex="0">
            <td><b translate="no">${escapeHtml(o.number)}</b></td>
            <td>${escapeHtml(o.supplierName)}</td>
            <td>${escapeHtml(erpFmt.day(o.orderDate))}</td>
            <td>${o.expectedDate ? escapeHtml(erpFmt.day(o.expectedDate)) : "—"}${o.late ? ` <span class="badge badge-danger">${escapeHtml(t("erp.po.late"))}</span>` : ""}</td>
            <td class="num">${escapeHtml(money(o.totalPaise))}</td>
            <td class="num">${o.receivedPct ? `${o.receivedPct}%` : "—"}</td>
            <td>${erpBuy.badge("po", o.status)}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("poQ").value.trim() || $("poStatus").value !== "pending" ? "erp.po.noneFound" : "erp.po.empty"))}</p>`;
    $("poMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const params = new URLSearchParams({ page: String(state.page), limit: String(LIMIT) });
    if ($("poStatus").value) params.set("status", $("poStatus").value);
    if ($("poQ").value.trim()) params.set("q", $("poQ").value.trim());
    if (erpBuy.params.get("supplier") && !erpBuy.params.get("new")) params.set("supplierId", erpBuy.params.get("supplier"));
    try {
      const data = await crmApi(`/erp/purchase-orders?${params}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("poTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("poAdd").hidden = true;
    }
  }

  // --- the editor ---------------------------------------------------------------------------------------
  let editor = null;
  const interState = () => erpBuy.interStateFor(state.ctx, state.supplier);

  function setSupplier(supplier) {
    state.supplier = supplier;
    $("poSupplier").value = supplier?.name || "";
    $("poSupplierHint").textContent = supplier
      ? [supplier.state ? t(interState() ? "erp.buy.igstFrom" : "erp.buy.cgstFrom", { state: supplier.state }) : t("erp.buy.stateUnknown"), supplier.phone].filter(Boolean).join(" · ")
      : "";
    editor?.totals();
  }

  async function openEditor(order = null, { supplierId } = {}) {
    try {
      state.ctx = await erpBuy.context();
    } catch (error) {
      showToast(erpBuy.blockedText(error), "error");
      return;
    }
    state.editing = order;
    $("poFormTitle").textContent = order ? t("erp.po.editTitle", { number: order.number }) : t("erp.po.new");
    $("poGodown").innerHTML = `<option value="">${escapeHtml(t("erp.po.godownAny"))}</option>${erpBuy.godownOptions(state.ctx.godowns, order?.godownId || "")}`;
    $("poDate").value = order ? order.orderDate.slice(0, 10) : erpFmt.indiaToday();
    $("poDate").max = erpFmt.indiaToday();
    $("poExpected").value = order?.expectedDate ? order.expectedDate.slice(0, 10) : "";
    $("poTerms").value = order?.terms || "";
    $("poTerms").placeholder = order ? "" : t("erp.po.termsPh");
    $("poNotes").value = order?.notes || "";
    $("poError").hidden = true;
    editor = erpBuy.lineEditor($("poLines"), { mode: "po", interState, roundOff: () => state.ctx.roundOff });
    setSupplier(null);
    if (order) {
      const products = await erpBuy.productsOf(order.items.map((l) => l.productId));
      editor.set(order.items.map((l) => erpBuy.editorLine(l, products.get(String(l.productId)))));
      setSupplier({ id: order.supplierId, name: order.supplier.name, stateCode: order.supplier.stateCode, state: order.supplier.state, phone: order.supplier.phone });
    } else if (supplierId) {
      try {
        setSupplier((await crmApi(`/erp/suppliers/${encodeURIComponent(supplierId)}`)).supplier);
      } catch {
        /* chosen in the form instead */
      }
    }
    $("poModal").classList.add("open");
    (state.supplier ? editor.focusPicker : () => $("poSupplier").focus())();
  }
  const closeEditor = () => $("poModal").classList.remove("open");
  erpBuy.supplierPicker($("poSupplier"), $("poSupplierList"), setSupplier);

  function bodyOf() {
    const body = {
      supplierId: state.supplier?.id, items: editor.payload(), orderDate: $("poDate").value || undefined,
      expectedDate: $("poExpected").value || (state.editing ? "" : undefined), godownId: $("poGodown").value || (state.editing ? "" : undefined),
      notes: $("poNotes").value.trim(),
    };
    if ($("poTerms").value.trim() || state.editing) body.terms = $("poTerms").value.trim();
    return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
  }

  async function save(andSend) {
    const body = bodyOf();
    const problem = !body.supplierId ? "erp.buy.chooseSupplier" : !body.items.length ? "erp.buy.addLines" : "";
    if (problem) {
      $("poError").textContent = t(problem);
      $("poError").hidden = false;
      return;
    }
    const sendWindow = andSend ? window.open("", "_blank") : null;
    $("poSave").disabled = true;
    $("poSaveSend").disabled = true;
    try {
      const saved = state.editing
        ? await crmApi(`/erp/purchase-orders/${encodeURIComponent(state.editing.id)}`, jsonRequest("PATCH", body))
        : await crmApi("/erp/purchase-orders", jsonRequest("POST", body));
      closeEditor();
      showToast(t(state.editing ? "erp.po.saved" : "erp.po.made", { number: saved.number }), "success");
      for (const warning of saved.warnings || []) showToast(warning.message, "warning");
      if (andSend) await send(saved.id, sendWindow);
      await load();
      openWindow(saved.id);
    } catch (error) {
      sendWindow?.close();
      $("poError").textContent = apiErrorMessage(error, t("erp.po.failed"));
      $("poError").hidden = false;
    } finally {
      $("poSave").disabled = false;
      $("poSaveSend").disabled = false;
    }
  }

  // Sent from the person's own WhatsApp: the message with the PDF link, to the supplier's number.
  async function send(id, win = window.open("", "_blank")) {
    try {
      const sent = await crmApi(`/erp/purchase-orders/${encodeURIComponent(id)}/send`, jsonRequest("POST", { lang: crmI18n.language() === "hi" ? "hi" : "en" }));
      if (win) win.location.href = sent.whatsappUrl;
      else window.location.href = sent.whatsappUrl;
      showToast(t(sent.phone ? "erp.po.sentTo" : "erp.po.sentChoose", { phone: sent.phone }), "success");
      return sent;
    } catch (error) {
      win?.close();
      showToast(apiErrorMessage(error, t("erp.po.failed")), "error");
      return null;
    }
  }

  // --- an order's window --------------------------------------------------------------------------------
  function windowHtml(o) {
    const id = encodeURIComponent(o.id);
    const editable = ["open", "sent"].includes(o.status) && !o.items.some((l) => l.receivedQty > 0);
    const goods = o.items.some((l) => l.productId);
    return `
      <div class="erp-item-actions">
        ${o.status !== "cancelled" && may("edit") ? `<button class="btn btn-primary btn-sm" type="button" data-send><i class="fa-brands fa-whatsapp"></i> ${escapeHtml(t(o.sentAt ? "erp.po.sendAgain" : "erp.po.send"))}</button>` : ""}
        <button class="btn btn-outline btn-sm" type="button" data-pdf><i class="fa-solid fa-file-pdf"></i> ${escapeHtml(t("erp.po.pdf"))}</button>
        ${o.status !== "cancelled" ? `<button class="btn btn-outline btn-sm" type="button" data-copy><i class="fa-solid fa-link"></i> ${escapeHtml(t("erp.po.copyLink"))}</button>` : ""}
        ${OPEN.includes(o.status) && goods && may("create") ? `<a class="btn btn-outline btn-sm" href="erp-grn.html?order=${id}"><i class="fa-solid fa-dolly"></i> ${escapeHtml(t("erp.grn.new"))}</a>` : ""}
        ${o.status !== "cancelled" && may("create") ? `<a class="btn btn-outline btn-sm" href="erp-bills.html?new=bill&order=${id}"><i class="fa-solid fa-file-invoice-dollar"></i> ${escapeHtml(t("erp.po.makeBill"))}</a>` : ""}
        ${editable && may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-edit>${escapeHtml(t("erp.po.edit"))}</button>` : ""}
        ${OPEN.includes(o.status) && may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-cancel>${escapeHtml(t(o.receivedPct ? "erp.po.close" : "erp.po.cancel"))}</button>` : ""}
      </div>
      ${o.status === "closed" || o.status === "cancelled" ? `<p class="erp-missing">${escapeHtml(t(o.status === "closed" ? "erp.po.closedNote" : "erp.po.cancelledNote", { date: erpFmt.day(o.closedAt || o.cancelledAt), reason: o.cancelReason || "—" }))}</p>` : ""}
      <div class="report-table"><table>
        <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.po.col.ordered"))}</th><th class="num">${escapeHtml(t("erp.po.col.received"))}</th><th class="num">${escapeHtml(t("erp.po.col.left"))}</th><th class="num">${escapeHtml(t("erp.buy.col.rate"))}</th><th class="num">${escapeHtml(t("erp.buy.col.gst"))}</th><th class="num">${escapeHtml(t("erp.buy.col.amount"))}</th></tr></thead>
        <tbody>${o.items.map((l) => `<tr>
          <td><b>${escapeHtml(l.name)}</b>${l.hsnSac ? `<small class="erp-sub">${escapeHtml(t("erp.buy.hsnShort", { code: l.hsnSac }))}</small>` : ""}</td>
          <td class="num">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td>
          <td class="num">${l.productId ? escapeHtml(erpFmt.qty(l.receivedQty)) : "—"}</td>
          <td class="num${l.leftQty > 0 ? " is-out" : ""}">${l.productId ? escapeHtml(erpFmt.qty(l.leftQty)) : "—"}</td>
          <td class="num">${escapeHtml(money(l.unitPricePaise))}${l.discountValue ? `<small class="erp-sub">${escapeHtml(t("erp.buy.discShort", { pct: l.discountValue }))}</small>` : ""}</td>
          <td class="num">${escapeHtml(`${l.gstRatePct}%`)}</td>
          <td class="num">${escapeHtml(money(l.totalPaise))}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      <div class="buy-totals buy-totals--window">${erpBuy.totalsHtml({ discount: 0, taxable: o.totals.taxablePaise, cgst: o.totals.cgstPaise, sgst: o.totals.sgstPaise, igst: o.totals.igstPaise, roundOff: o.totals.roundOffPaise, grand: o.totals.grandTotalPaise }, o.interState)}</div>
      ${o.terms ? `<h4 class="erp-item-h">${escapeHtml(t("erp.po.terms"))}</h4><p class="buy-text">${escapeHtml(o.terms)}</p>` : ""}
      ${o.notes ? `<h4 class="erp-item-h">${escapeHtml(t("erp.po.notes"))}</h4><p class="buy-text">${escapeHtml(o.notes)}</p>` : ""}
      <h4 class="erp-item-h">${escapeHtml(t("nav.erpGrn"))}</h4>
      ${o.receipts.length ? `<ul class="erp-list buy-list">${o.receipts.map((r) => `<li>
        <span><a href="erp-grn.html?id=${encodeURIComponent(r.id)}"><b>${escapeHtml(r.number)}</b></a> <small>${escapeHtml(erpFmt.day(r.receivedAt))}</small></span>
        <span class="erp-list__right">${escapeHtml(money(r.valuePaise))} ${erpBuy.badge("grn", r.status)}${r.billed ? ` <span class="badge badge-neutral">${escapeHtml(t("erp.grn.billed"))}</span>` : ""}</span>
      </li>`).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.po.noReceipts"))}</p>`}
      <h4 class="erp-item-h">${escapeHtml(t("nav.erpBills"))}</h4>
      ${o.bills.length ? `<ul class="erp-list buy-list">${o.bills.map((b) => `<li>
        <span><a href="erp-bills.html?id=${encodeURIComponent(b.id)}"><b>${escapeHtml(b.number)}</b></a> <small>${escapeHtml([b.supplierInvoiceNo, erpFmt.day(b.billDate)].filter(Boolean).join(" · "))}</small></span>
        <span class="erp-list__right">${escapeHtml(money(b.payablePaise))} ${erpBuy.badge("bill", b.status)}</span>
      </li>`).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.po.noBills"))}</p>`}`;
  }

  async function openWindow(id) {
    try {
      const order = await crmApi(`/erp/purchase-orders/${encodeURIComponent(id)}`);
      state.open = order;
      $("poWinTitle").textContent = `${order.number} · ${order.supplier.name}`;
      $("poWinFacts").innerHTML = [
        escapeHtml(t("erp.po.facts", { date: erpFmt.day(order.orderDate), total: money(order.totals.grandTotalPaise) })),
        order.expectedDate ? escapeHtml(t("erp.po.factsBy", { date: erpFmt.day(order.expectedDate) })) : "",
        order.godown ? escapeHtml(t("erp.po.factsTo", { godown: order.godown.name })) : "",
        erpBuy.badge("po", order.status),
      ].filter(Boolean).join(" · ");
      $("poWinBody").innerHTML = windowHtml(order);
      $("poWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("poWin").classList.remove("open");
    state.open = null;
  };

  $("poWinBody").addEventListener("click", async (event) => {
    const o = state.open;
    if (!o) return;
    if (event.target.closest("[data-send]")) {
      if (await send(o.id)) openWindow(o.id);
    } else if (event.target.closest("[data-pdf]")) {
      crmDownload(`/erp/purchase-orders/${encodeURIComponent(o.id)}/pdf`, `${o.number.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`).catch((error) => showToast(apiErrorMessage(error, t("erp.loadFailed")), "error"));
    } else if (event.target.closest("[data-copy]")) {
      try {
        await navigator.clipboard.writeText(o.shareUrl);
        showToast(t("erp.po.linkCopied"), "success");
      } catch {
        window.prompt(t("erp.po.copyLink"), o.shareUrl);
      }
    } else if (event.target.closest("[data-edit]")) {
      closeWindow();
      openEditor(o);
    } else if (event.target.closest("[data-cancel]")) {
      const reason = window.prompt(t(o.receivedPct ? "erp.po.closeAsk" : "erp.po.cancelAsk", { number: o.number }), "");
      if (reason === null) return;
      try {
        const done = await crmApi(`/erp/purchase-orders/${encodeURIComponent(o.id)}/cancel`, jsonRequest("POST", { reason: reason.trim() }));
        showToast(t(done.status === "closed" ? "erp.po.closedDone" : "erp.po.cancelledDone", { number: o.number }), "success");
        await load();
        openWindow(o.id);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.po.failed")), "error");
      }
    }
  });

  // --- the page --------------------------------------------------------------------------------------------
  for (const overlay of [$("poModal"), $("poWin")]) {
    const close = overlay.id === "poModal" ? closeEditor : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("poForm").addEventListener("submit", (event) => {
    event.preventDefault();
    save(false);
  });
  $("poSaveSend").addEventListener("click", () => save(true));
  $("poTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("poTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("poQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  $("poStatus").addEventListener("change", () => load());
  $("poMore").addEventListener("click", () => load({ more: true }));
  $("poAdd").addEventListener("click", () => openEditor());
  $("poAdd").hidden = !may("create");

  crmI18n.ready.then(async () => {
    await load();
    if (erpBuy.params.get("id")) openWindow(erpBuy.params.get("id"));
    else if (erpBuy.params.get("new") && may("create")) openEditor(null, { supplierId: erpBuy.params.get("supplier") });
  });
})();
