/**
 * erp-counter.js — agreem360 ERP → Counter bill (D159; docs/ERP.md section 6): a sale over the
 * counter in one go. Scan or search products (rates from the price list — the customer's, else the
 * counter's — with GST in them or not), a customer if known (else a walk-in), how it is paid (cash
 * with the change, UPI, card, or on credit); saved, it is an order delivered at once, its stock out of
 * the godown, its tax invoice and its payment. A receipt prints on a label printer (80 mm) or A4.
 * POST/GET /erp/counter, GET /erp/sales/context, GET /erp/invoices/:id/pdf.
 */
(function erpCounter() {
  const $ = (id) => document.getElementById(id);
  const { money, toPaise, inputRupees, may } = erpBuy;
  const state = { ctx: null, customer: null, mode: "cash", total: 0, receivedTouched: false, done: null, busy: false };
  let lines = null;

  const kind = (o) => (o.duePaise > 0 ? `<span class="badge badge-warning">${escapeHtml(t("erp.sell.due", { amount: money(o.duePaise) }))}</span>` : `<span class="badge badge-success">${escapeHtml(t("erp.buy.status.payment.done"))}</span>`);
  const time = (iso) => new Date(iso).toLocaleString(crmI18n.locale(), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

  async function loadRecent() {
    try {
      const data = await crmApi("/erp/counter?limit=20");
      $("ctRecent").innerHTML = data.items.length
        ? `<table>
            <thead><tr><th>${escapeHtml(t("erp.sell.col.when"))}</th><th>${escapeHtml(t("erp.sell.col.bill"))}</th><th>${escapeHtml(t("erp.sell.customer"))}</th><th class="num">${escapeHtml(t("erp.buy.total"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
            <tbody>${data.items.map((o) => `<tr>
              <td>${escapeHtml(time(o.at))}</td>
              <td><a href="Orders.html?id=${encodeURIComponent(o.id)}" translate="no">${escapeHtml(o.invoice?.number || o.number)}</a>${o.invoice ? `<small class="erp-sub" translate="no">${escapeHtml(o.number)}</small>` : ""}</td>
              <td>${escapeHtml(o.customer)}</td>
              <td class="num">${escapeHtml(money(o.totalPaise))}</td>
              <td>${kind(o)}</td>
            </tr>`).join("")}</tbody>
          </table>`
        : `<p class="erp-empty">${escapeHtml(t("erp.sell.noneYet"))}</p>`;
    } catch (error) {
      $("ctRecent").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
    }
  }

  // --- the payment --------------------------------------------------------------------------------
  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll("[data-mode]").forEach((button) => {
      const on = button.dataset.mode === mode;
      button.classList.toggle("active", on);
      button.setAttribute("aria-checked", String(on));
    });
    $("ctReceivedField").hidden = mode === "credit";
    $("ctRefField").hidden = !["upi", "card"].includes(mode);
    if (mode !== "cash" && mode !== "credit") {
      $("ctReceived").value = inputRupees(state.total);
      state.receivedTouched = false;
    }
    showChange();
  }
  function showChange() {
    const received = toPaise($("ctReceived").value) || 0;
    const box = $("ctChange");
    if (state.mode === "credit" || !state.total) {
      box.textContent = state.mode === "credit" && state.total ? t("erp.sell.onCreditNote", { amount: money(state.total) }) : "";
      box.className = "sell-change";
      return;
    }
    if (received > state.total) {
      box.textContent = t("erp.sell.change", { amount: money(received - state.total) });
      box.className = "sell-change is-change";
    } else if (received && received < state.total) {
      box.textContent = t("erp.sell.short", { amount: money(state.total - received) });
      box.className = "sell-change is-short";
    } else box.textContent = "";
  }
  function onTotals(sums) {
    state.total = sums.grand;
    $("ctTotal").textContent = money(sums.grand);
    if (!state.receivedTouched && state.mode !== "credit") $("ctReceived").value = sums.grand ? inputRupees(sums.grand) : "";
    showChange();
  }

  // --- the customer -------------------------------------------------------------------------------
  function setCustomer(customer) {
    state.customer = customer;
    $("ctName").value = customer ? customer.company || customer.name : "";
    $("ctPhone").value = customer && !String(customer.phone).includes("•") ? customer.phone : "";
    $("ctGstin").value = customer?.gstin || "";
    $("ctCustomerHint").textContent = customer ? [customer.city, customer.priceListName && t("erp.sell.onList", { name: customer.priceListName })].filter(Boolean).join(" · ") : "";
    if (customer?.priceListId && [...$("ctList").options].some((o) => o.value === String(customer.priceListId))) {
      $("ctList").value = customer.priceListId;
      lines.reprice({ fromList: true });
    }
  }
  erpSell.customerPicker($("ctCustomer"), $("ctCustomerList"), setCustomer);
  $("ctCustomer").addEventListener("input", () => {
    if (!$("ctCustomer").value.trim() && state.customer) setCustomer(null);
  });

  // --- saving -------------------------------------------------------------------------------------
  function bodyOf() {
    const handed = state.mode === "credit" ? 0 : toPaise($("ctReceived").value) ?? state.total;
    const customer = {
      ...(state.customer && { contactId: state.customer.id }),
      name: $("ctName").value.trim(), phone: $("ctPhone").value.trim(), gstin: $("ctGstin").value.trim().toUpperCase(),
    };
    return {
      customer: Object.fromEntries(Object.entries(customer).filter(([, v]) => v !== "")),
      godownId: $("ctGodown").value || undefined, priceListId: $("ctList").value || undefined, inclusive: $("ctInclusive").checked,
      items: lines.payload(),
      payment: { method: state.mode === "credit" ? "cash" : state.mode, amountPaise: Math.max(handed, 0), reference: $("ctRef").value.trim() },
    };
  }

  async function save() {
    if (state.busy) return;
    const body = bodyOf();
    if (!body.items.length) {
      $("ctError").textContent = t("erp.sell.addItems");
      $("ctError").hidden = false;
      lines.focus();
      return;
    }
    state.busy = true;
    $("ctSave").disabled = true;
    $("ctError").hidden = true;
    try {
      const result = await crmApi("/erp/counter", jsonRequest("POST", body));
      state.done = { ...result, body };
      showDone(result);
      loadRecent();
    } catch (error) {
      $("ctError").textContent = apiErrorMessage(error, t("erp.sell.failed"));
      $("ctError").hidden = false;
    } finally {
      state.busy = false;
      $("ctSave").disabled = false;
    }
  }

  function showDone(result) {
    const o = result.order;
    $("ctDoneTitle").textContent = result.invoice ? t("erp.sell.doneTitle", { number: result.invoice.number }) : t("erp.sell.doneOrder", { number: o.number });
    const row = (label, value, cls = "") => `<div class="buy-totals__row ${cls}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`;
    $("ctDoneBody").innerHTML = `
      ${result.invoiceError ? `<p class="erp-missing">${escapeHtml(t("erp.sell.noInvoice", { reason: result.invoiceError }))}</p>` : ""}
      <div class="buy-totals sell-done">
        ${row(t("erp.buy.total"), money(o.totals.grandTotalPaise), "is-total")}
        ${result.paidPaise ? row(t("erp.sell.paid"), money(result.paidPaise)) : ""}
        ${result.changePaise ? row(t("erp.sell.giveBack"), money(result.changePaise), "is-total sell-give") : ""}
        ${result.duePaise ? row(t("erp.sell.stillDue"), money(result.duePaise)) : ""}
      </div>
      <p class="report-note">${escapeHtml([o.billTo?.name, o.number].filter(Boolean).join(" · "))}</p>`;
    $("ctPdf").hidden = !result.invoice;
    const phone = String(o.billTo?.phone || "").replace(/\D/g, "");
    $("ctWhatsapp").hidden = !phone || phone.length < 10;
    $("ctDone").classList.add("open");
    $("ctNext").focus();
  }

  function clearBill() {
    lines.clear();
    setCustomer(null);
    $("ctCustomer").value = "";
    $("ctRef").value = "";
    state.receivedTouched = false;
    $("ctReceived").value = "";
    setMode("cash");
    if (state.ctx) $("ctList").value = state.ctx.priceLists.find((l) => l.isDefault)?.id || "";
    $("ctError").hidden = true;
    lines.focus();
  }

  // The receipt for a label printer (80 mm), from the bill as saved.
  function printReceipt() {
    const { order: o, invoice } = state.done || {};
    if (!o) return;
    const c = state.ctx?.company || {};
    const line = (label, value, strong = false) => `<div class="sell-receipt__row${strong ? " is-strong" : ""}"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
    $("ctReceipt").innerHTML = `
      <div class="sell-receipt__head"><b>${escapeHtml(c.name || "")}</b><small>${escapeHtml([c.address, c.city].filter(Boolean).join(", "))}</small>${c.gstin ? `<small>${escapeHtml(t("erp.sell.gstinShort", { gstin: c.gstin }))}</small>` : ""}</div>
      <div class="sell-receipt__meta">${escapeHtml(t(invoice ? "erp.sell.receiptTax" : "erp.sell.receiptOrder", { number: invoice?.number || o.number }))}<br />${escapeHtml(time(o.orderDate))} · ${escapeHtml(o.billTo?.name || "")}</div>
      <div class="sell-receipt__lines">${o.items.map((i) => `<div class="sell-receipt__item"><span>${escapeHtml(i.name)}</span><span>${escapeHtml(`${erpFmt.qty(i.quantity)} ${i.unit} × ${money(i.unitPricePaise)}`)}</span><span>${escapeHtml(money(i.totalPaise))}</span></div>`).join("")}</div>
      <div class="sell-receipt__totals">
        ${line(t("erp.buy.taxable"), money(o.totals.taxablePaise))}
        ${line(t("erp.buy.cgst"), money(o.totals.cgstPaise))}
        ${line(t("erp.buy.sgst"), money(o.totals.sgstPaise))}
        ${o.totals.roundOffPaise ? line(t("erp.buy.roundOff"), money(o.totals.roundOffPaise)) : ""}
        ${line(t("erp.buy.total"), money(o.totals.grandTotalPaise), true)}
        ${state.done.paidPaise ? line(t("erp.sell.paid"), money(state.done.paidPaise)) : ""}
        ${state.done.changePaise ? line(t("erp.sell.giveBack"), money(state.done.changePaise)) : ""}
        ${state.done.duePaise ? line(t("erp.sell.stillDue"), money(state.done.duePaise), true) : ""}
      </div>
      <div class="sell-receipt__foot">${escapeHtml(t("erp.sell.thanks"))}</div>`;
    document.body.classList.add("sell-printing");
    window.print();
    setTimeout(() => document.body.classList.remove("sell-printing"), 500);
  }

  function shareOnWhatsapp() {
    const { order: o, invoice } = state.done || {};
    if (!o) return;
    const phone = String(o.billTo?.phone || "").replace(/\D/g, "");
    const text = t("erp.sell.waText", { company: state.ctx?.company?.name || "", number: invoice?.number || o.number, total: money(o.totals.grandTotalPaise) });
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  }

  // --- the page -------------------------------------------------------------------------------------
  async function start() {
    try {
      state.ctx = await erpSell.context();
    } catch (error) {
      $("ctLines").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("ctSave").disabled = true;
      loadRecent();
      return;
    }
    const ctx = state.ctx;
    $("ctNoGst").hidden = ctx.company.canInvoice;
    $("ctSave").disabled = !ctx.company.canInvoice || !may("create");
    $("ctList").innerHTML = erpSell.listOptions(ctx.priceLists, ctx.priceLists.find((l) => l.isDefault)?.id || "", { none: true });
    $("ctGodown").innerHTML = erpBuy.godownOptions(ctx.godowns, ctx.godowns.find((g) => g.isDefault)?.id);
    lines = erpSell.lineEditor($("ctLines"), { mode: "counter", listId: () => $("ctList").value, inclusive: () => $("ctInclusive").checked, onChange: onTotals });
    setMode("cash");
    lines.focus();
    loadRecent();
  }

  document.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode)));
  $("ctReceived").addEventListener("input", () => {
    state.receivedTouched = $("ctReceived").value !== "";
    showChange();
  });
  $("ctList").addEventListener("change", () => lines?.reprice({ fromList: true }));
  $("ctInclusive").addEventListener("change", () => lines?.switchInclusive($("ctInclusive").checked));
  $("ctSave").addEventListener("click", save);
  $("ctClear").addEventListener("click", clearBill);
  $("ctPrint").addEventListener("click", printReceipt);
  $("ctPdf").addEventListener("click", () => {
    const invoice = state.done?.invoice;
    if (invoice) crmDownload(`/erp/invoices/${encodeURIComponent(invoice.id)}/pdf`, `${invoice.number.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`).catch((error) => showToast(apiErrorMessage(error, t("erp.loadFailed")), "error"));
  });
  $("ctWhatsapp").addEventListener("click", shareOnWhatsapp);
  const closeDone = () => {
    $("ctDone").classList.remove("open");
    clearBill();
  };
  $("ctNext").addEventListener("click", closeDone);
  $("ctDone").addEventListener("click", (event) => {
    if (event.target === $("ctDone") || event.target.closest("[data-close]")) closeDone();
  });
  $("ctDone").addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeDone();
  });
  // F2 saves the bill (a counter works from the keyboard); F4 starts the next.
  document.addEventListener("keydown", (event) => {
    if (event.key === "F2" && !$("ctDone").classList.contains("open")) {
      event.preventDefault();
      save();
    }
    if (event.key === "F4") {
      event.preventDefault();
      if ($("ctDone").classList.contains("open")) closeDone();
      else clearBill();
    }
  });

  crmI18n.ready.then(start);
})();
