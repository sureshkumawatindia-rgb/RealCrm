/**
 * erp-bills.js — agreem360 ERP → Purchase bills (D158; docs/ERP.md section 5): suppliers' bills as
 * they wrote them (their number, date and GST — the input tax the company may claim), payments to
 * suppliers, debit notes (goods sent back, or an amount taken back), and what is to pay by how late it
 * is. A bill brings its goods into stock itself, or covers goods already received, or has none
 * (services, freight). A payment settles the bills ticked with it first, then the oldest; what is
 * left waits as an advance for the next bill.
 * GET/POST /erp/purchase-bills (+ .csv, /:id, PATCH, /:id/cancel), POST /erp/debit-notes (/:id/cancel),
 * GET/POST /erp/supplier-payments (/:id/cancel), GET /erp/payables.
 */
(function erpBills() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const { money, may, params } = erpBuy;
  const TABS = ["bills", "payments", "notes", "payables"];
  const state = {
    tab: TABS.includes(params.get("tab")) ? params.get("tab") : "bills", page: 1, items: [], timer: null, ctx: null, open: null,
    bill: { supplier: null, order: null, receipts: [], dueTouched: false }, pay: { supplier: null, bills: [], amountTouched: false }, note: { supplier: null, bills: [] },
  };
  const kpi = (label, value, sub = "", cls = "") => `<div class="stat-card ${cls}"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(String(value))}</div><div class="report-note">${escapeHtml(sub)}</div></div>`;
  const today = () => erpFmt.indiaToday();
  const plural = (n, key) => t(`${key}.${n === 1 ? "one" : "many"}`, { n: Number(n || 0).toLocaleString("en-IN") });
  const late = (date) => Boolean(date) && date.slice(0, 10) < today();

  // --- the lists -------------------------------------------------------------------------------------------
  const STATUS_OPTIONS = {
    bills: [["", "erp.bill.f.all"], ["due", "erp.bill.f.due"], ["overdue", "erp.bill.f.overdue"], ["paid", "erp.buy.status.bill.paid"], ["cancelled", "erp.buy.status.bill.cancelled"]],
    payments: [["", "erp.pay.f.done"], ["cancelled", "erp.buy.status.payment.cancelled"]],
    notes: [["", "erp.dn.f.all"], ["cancelled", "erp.buy.status.debit_note.cancelled"]],
  };
  const ADD = { bills: "erp.bill.new", payments: "erp.pay.new", notes: "erp.dn.new", payables: "erp.pay.new" };

  function setTab(tab) {
    state.tab = TABS.includes(tab) ? tab : "bills";
    document.querySelectorAll("[data-bl-tab]").forEach((button) => {
      const on = button.dataset.blTab === state.tab;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", String(on));
    });
    $("blBar").querySelector(".erp-filters").hidden = state.tab === "payables";
    if (STATUS_OPTIONS[state.tab]) $("blStatus").innerHTML = STATUS_OPTIONS[state.tab].map(([value, key]) => erpBuy.opt(value, t(key))).join("");
    $("blCsv").hidden = !["bills", "notes"].includes(state.tab);
    $("blAddText").textContent = t(ADD[state.tab]);
    $("blAdd").hidden = !may("create");
    const url = new URL(window.location.href);
    url.searchParams.set("tab", state.tab);
    window.history.replaceState(null, "", url);
    load();
  }

  const settledText = (p) => [
    ...p.allocations.map((a) => (a.opening ? t("erp.pay.openingShort", { amount: money(a.amountPaise) }) : `${a.billNumber} ${money(a.amountPaise)}`)),
    p.advancePaise ? t("erp.pay.advanceShort", { amount: money(p.advancePaise) }) : "",
  ].filter(Boolean).join(" · ");

  function billsTable(items) {
    return `<table>
      <thead><tr><th>${escapeHtml(t("erp.bill.col.number"))}</th><th>${escapeHtml(t("erp.bill.date"))}</th><th>${escapeHtml(t("erp.buy.supplier"))}</th><th class="num">${escapeHtml(t("erp.buy.total"))}</th><th>${escapeHtml(t("erp.bill.due"))}</th><th class="num">${escapeHtml(t("erp.bill.col.toPay"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
      <tbody>${items.map((b) => `<tr data-open="${escapeHtml(b.id)}" tabindex="0"${b.status === "cancelled" ? ' class="is-undone"' : ""}>
        <td><b translate="no">${escapeHtml(b.number)}</b>${b.supplierInvoiceNo ? `<small class="erp-sub">${escapeHtml(t("erp.bill.theirs", { no: b.supplierInvoiceNo }))}</small>` : ""}</td>
        <td>${escapeHtml(erpFmt.day(b.billDate))}</td>
        <td>${escapeHtml(b.supplier.name || "")}</td>
        <td class="num">${escapeHtml(money(b.payablePaise))}${b.reverseCharge ? `<small class="erp-sub">${escapeHtml(t("erp.bill.rcmShort"))}</small>` : ""}</td>
        <td class="${b.duePaise && late(b.dueDate) ? "is-out" : ""}">${b.dueDate ? escapeHtml(erpFmt.day(b.dueDate)) : "—"}</td>
        <td class="num">${b.duePaise ? escapeHtml(money(b.duePaise)) : "—"}</td>
        <td>${erpBuy.badge("bill", b.status)}</td>
      </tr>`).join("")}</tbody>
    </table>`;
  }
  function notesTable(items) {
    return `<table>
      <thead><tr><th>${escapeHtml(t("erp.bill.col.number"))}</th><th>${escapeHtml(t("erp.dn.date"))}</th><th>${escapeHtml(t("erp.buy.supplier"))}</th><th>${escapeHtml(t("erp.dn.bill"))}</th><th>${escapeHtml(t("erp.dn.reason"))}</th><th class="num">${escapeHtml(t("erp.buy.total"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
      <tbody>${items.map((n) => `<tr data-open="${escapeHtml(n.id)}" tabindex="0"${n.status === "cancelled" ? ' class="is-undone"' : ""}>
        <td><b translate="no">${escapeHtml(n.number)}</b>${n.returnsGoods ? `<small class="erp-sub">${escapeHtml(t("erp.dn.goodsBack"))}</small>` : ""}</td>
        <td>${escapeHtml(erpFmt.day(n.billDate))}</td>
        <td>${escapeHtml(n.supplier.name || "")}</td>
        <td translate="no">${escapeHtml(n.billNumber || "—")}</td>
        <td>${escapeHtml(n.reason || "—")}</td>
        <td class="num">${escapeHtml(money(n.payablePaise))}</td>
        <td>${erpBuy.badge("debit_note", n.status)}</td>
      </tr>`).join("")}</tbody>
    </table>`;
  }
  function paymentsTable(items) {
    return `<table>
      <thead><tr><th>${escapeHtml(t("erp.bill.col.number"))}</th><th>${escapeHtml(t("erp.pay.date"))}</th><th>${escapeHtml(t("erp.buy.supplier"))}</th><th>${escapeHtml(t("erp.pay.mode"))}</th><th class="num">${escapeHtml(t("erp.pay.amountShort"))}</th><th>${escapeHtml(t("erp.pay.settled"))}</th><th></th></tr></thead>
      <tbody>${items.map((p) => `<tr${p.status === "cancelled" ? ' class="is-undone"' : ""}>
        <td><b translate="no">${escapeHtml(p.number)}</b></td>
        <td>${escapeHtml(erpFmt.day(p.paidAt))}</td>
        <td><a href="erp-suppliers.html?id=${encodeURIComponent(p.supplierId)}">${escapeHtml(p.supplierName)}</a></td>
        <td>${escapeHtml(t(`erp.pay.mode.${p.mode}`))}${p.reference ? `<small class="erp-sub" translate="no">${escapeHtml(p.reference)}</small>` : ""}</td>
        <td class="num">${escapeHtml(money(p.amountPaise))}</td>
        <td><small>${escapeHtml(p.status === "cancelled" ? t("erp.pay.cancelledNote", { reason: p.cancelReason || "—" }) : settledText(p) || "—")}</small></td>
        <td>${p.status === "done" && may("delete") ? `<button type="button" class="btn btn-outline btn-sm" data-cancel-payment="${escapeHtml(p.id)}">${escapeHtml(t("erp.pay.cancel"))}</button>` : erpBuy.badge("payment", p.status)}</td>
      </tr>`).join("")}</tbody>
    </table>`;
  }

  // --- to pay, by how late ---
  const BUCKETS = ["not_due", "1-30", "31-60", "60+"];
  function payablesHtml(p) {
    const most = Math.max(1, ...BUCKETS.map((b) => p.buckets[b].duePaise));
    const itemLine = (i) => `<li>
      <span>${i.kind === "opening" ? `<b>${escapeHtml(t("erp.sup.openingRow"))}</b>` : `<a href="erp-bills.html?id=${encodeURIComponent(i.id)}"><b>${escapeHtml(i.number)}</b></a>`} <small>${escapeHtml([i.supplierName, i.supplierInvoiceNo].filter(Boolean).join(" · "))}</small></span>
      <span class="erp-list__right">${escapeHtml(money(i.duePaise))} <small class="${i.daysLate ? "is-out" : ""}">${escapeHtml(i.daysLate ? t("erp.payables.daysLate", { n: i.daysLate }) : t("erp.bill.dueOn", { date: erpFmt.day(i.dueDate) }))}</small></span>
    </li>`;
    return `
      <div class="stat-grid erp-kpis">
        ${kpi(t("erp.sup.kpi.due"), money(p.duePaise), plural(p.count, "erp.payables.count"), p.duePaise ? "warning" : "")}
        ${kpi(t("erp.payables.overdue"), money(p.overduePaise), t("erp.payables.overdueSub"), p.overduePaise ? "danger" : "")}
        ${kpi(t("erp.sup.kpi.ahead"), money(p.creditPaise), t("erp.sup.kpi.aheadSub"))}
      </div>
      <div class="erp-grid">
        <div class="panel">
          <div class="panel-head"><h3>${escapeHtml(t("erp.payables.byAge"))}</h3></div>
          <ul class="erp-bars">${BUCKETS.map((b) => `<li class="erp-bar${b === "60+" && p.buckets[b].count ? " is-old" : ""}">
            <span class="erp-bar__label">${escapeHtml(t(`erp.payables.bucket.${b}`))}</span>
            <span class="erp-bar__track" aria-hidden="true"><span style="width: ${Math.round((p.buckets[b].duePaise / most) * 100)}%"></span></span>
            <span class="erp-bar__value">${escapeHtml(money(p.buckets[b].duePaise))} <small>${escapeHtml(plural(p.buckets[b].count, "erp.payables.bills"))}</small></span>
          </li>`).join("")}</ul>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>${escapeHtml(t("erp.payables.dueSoon"))}</h3></div>
          ${p.dueSoon.length ? `<ul class="erp-list buy-list">${p.dueSoon.map(itemLine).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.payables.noneSoon"))}</p>`}
        </div>
        <div class="panel">
          <div class="panel-head"><h3>${escapeHtml(t("erp.payables.overdueList"))}</h3></div>
          ${p.overdue.length ? `<ul class="erp-list buy-list">${p.overdue.map(itemLine).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.payables.noneOverdue"))}</p>`}
        </div>
        <div class="panel">
          <div class="panel-head"><h3>${escapeHtml(t("erp.payables.bySupplier"))}</h3></div>
          ${p.suppliers.length ? `<ul class="erp-list buy-list">${p.suppliers.map((s) => `<li>
            <span><a href="erp-suppliers.html?id=${encodeURIComponent(s.id)}"><b>${escapeHtml(s.name)}</b></a> <small>${escapeHtml(plural(s.bills, "erp.payables.bills"))}${s.overduePaise ? ` · ${escapeHtml(t("erp.payables.ofWhichLate", { amount: money(s.overduePaise) }))}` : ""}</small></span>
            <span class="erp-list__right">${escapeHtml(money(s.duePaise))} ${may("create") ? `<button type="button" class="btn btn-outline btn-sm" data-pay-supplier="${escapeHtml(s.id)}">${escapeHtml(t("erp.payables.pay"))}</button>` : ""}</span>
          </li>`).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.payables.none"))}</p>`}
        </div>
      </div>`;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    $("blMore").hidden = true;
    if (state.tab === "payables") {
      $("blSummary").textContent = "";
      try {
        $("blTable").innerHTML = payablesHtml(await crmApi("/erp/payables"));
      } catch (error) {
        $("blTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      }
      return;
    }
    const query = new URLSearchParams({ page: String(state.page), limit: String(LIMIT) });
    if (state.tab !== "payments") query.set("kind", state.tab === "notes" ? "debit_note" : "bill");
    if ($("blStatus").value) query.set("status", $("blStatus").value);
    if ($("blQ").value.trim()) query.set("q", $("blQ").value.trim());
    if ($("blFrom").value) query.set("from", $("blFrom").value);
    if ($("blTo").value) query.set("to", $("blTo").value);
    if (params.get("supplier") && !params.get("new")) query.set("supplierId", params.get("supplier"));
    try {
      const data = await crmApi(`${state.tab === "payments" ? "/erp/supplier-payments" : "/erp/purchase-bills"}?${query}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      const s = data.summary;
      $("blSummary").textContent = state.tab === "bills"
        ? t("erp.bill.summary", { n: data.pagination.total, total: money(s.payablePaise), due: money(s.duePaise), itc: money(s.itcPaise) })
        : state.tab === "notes" ? t("erp.dn.summary", { n: data.pagination.total, total: money(s.payablePaise) })
          : t("erp.pay.summary", { n: data.pagination.total, total: money(s.amountPaise), advance: money(s.advancePaise) });
      const filtered = $("blQ").value.trim() || $("blStatus").value || $("blFrom").value || $("blTo").value;
      $("blTable").innerHTML = state.items.length
        ? (state.tab === "bills" ? billsTable : state.tab === "notes" ? notesTable : paymentsTable)(state.items)
        : `<p class="erp-empty">${escapeHtml(t(filtered ? "erp.bill.noneFound" : `erp.${state.tab === "bills" ? "bill" : state.tab === "notes" ? "dn" : "pay"}.empty`))}</p>`;
      $("blMore").hidden = !data.pagination.hasNextPage;
    } catch (error) {
      $("blSummary").textContent = "";
      $("blTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("blAdd").hidden = true;
    }
  }

  // --- a bill ------------------------------------------------------------------------------------------------
  let billLines = null;
  const billInterState = () => ($("billTax").value ? $("billTax").value === "inter" : erpBuy.interStateFor(state.ctx, state.bill.supplier));
  const roundOffPaise = (input) => (input.value.trim() === "" ? null : Math.max(-100, Math.min(100, erpBuy.toPaise(input.value) ?? 0)));
  const billExtra = () => ({ reverseCharge: $("billRcm").checked, roundOffPaise: roundOffPaise($("billRound")) });

  function setBillDue() {
    if (state.bill.dueTouched || !$("billDate").value) return;
    const days = state.bill.supplier?.creditDays || 0;
    const due = new Date(`${$("billDate").value}T12:00:00+05:30`);
    due.setDate(due.getDate() + days);
    $("billDue").value = new Date(due.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
    $("billDueHint").textContent = days ? t("erp.bill.dueHint", { n: days }) : t("erp.bill.dueCash");
  }

  function billGoodsMode() {
    const mode = $("billGoods").value;
    $("billWithRow").hidden = mode !== "with";
    $("billReceiptsField").hidden = mode !== "receipts";
    billLines?.refresh();
  }

  function receiptsHtml() {
    if (!state.bill.supplier) return `<p class="settings-hint">${escapeHtml(t("erp.buy.chooseSupplier"))}</p>`;
    if (!state.bill.receipts.length) return `<p class="settings-hint">${escapeHtml(t("erp.bill.noReceipts"))}</p>`;
    return state.bill.receipts.map((r) => `<label class="erp-check buy-check"><input type="checkbox" data-receipt="${escapeHtml(r.id)}"${r.picked ? " checked" : ""} />
      <span><b translate="no">${escapeHtml(r.number)}</b> · ${escapeHtml(erpFmt.day(r.receivedAt))}${r.purchaseOrderNumber ? ` · ${escapeHtml(r.purchaseOrderNumber)}` : ""} · ${escapeHtml(money(r.valuePaise))}</span></label>`).join("");
  }

  // The lines of the ticked goods receipts, at their rates (the bill is then made as the supplier wrote it).
  async function fillFromReceipts() {
    const picked = state.bill.receipts.filter((r) => r.picked);
    const products = await erpBuy.productsOf(picked.flatMap((r) => r.items.map((l) => l.productId)));
    billLines.set(picked.flatMap((r) => r.items.map((l) => ({ ...erpBuy.editorLine(l, products.get(String(l.productId))), fixedUnit: true }))));
  }

  async function setBillSupplier(supplier, { keepReceipts = false } = {}) {
    state.bill.supplier = supplier;
    $("billSupplier").value = supplier?.name || "";
    $("billSupplierHint").textContent = supplier ? [supplier.gstin, supplier.state, supplier.creditDays ? t("erp.sup.days", { n: supplier.creditDays }) : ""].filter(Boolean).join(" · ") : "";
    if (!keepReceipts) {
      state.bill.receipts = [];
      if (supplier) {
        try {
          state.bill.receipts = (await crmApi(`/erp/goods-receipts?unbilled=true&limit=100&supplierId=${encodeURIComponent(supplier.id)}`)).items;
        } catch {
          state.bill.receipts = [];
        }
      }
    }
    $("billReceipts").innerHTML = receiptsHtml();
    setBillDue();
    billLines?.totals();
  }

  async function openBill({ supplierId, orderId, receiptId } = {}) {
    try {
      state.ctx = await erpBuy.context();
    } catch (error) {
      showToast(erpBuy.blockedText(error), "error");
      return;
    }
    state.bill = { supplier: null, order: null, receipts: [], dueTouched: false };
    $("billGodown").innerHTML = erpBuy.godownOptions(state.ctx.godowns, state.ctx.godowns.find((g) => g.isDefault)?.id);
    for (const id of ["billDate", "billReceived"]) {
      $(id).value = today();
      $(id).max = today();
    }
    for (const id of ["billNo", "billRound", "billNotes", "billTax"]) $(id).value = "";
    $("billGoods").value = "with";
    $("billItc").checked = true;
    $("billRcm").checked = false;
    $("billError").hidden = true;
    billLines = erpBuy.lineEditor($("billLines"), {
      mode: "bill", interState: billInterState, roundOff: () => state.ctx.roundOff, extra: billExtra, stock: () => $("billGoods").value === "with",
    });
    await setBillSupplier(null);
    try {
      if (orderId) {
        const order = await crmApi(`/erp/purchase-orders/${encodeURIComponent(orderId)}`);
        state.bill.order = order;
        await setBillSupplier((await crmApi(`/erp/suppliers/${encodeURIComponent(order.supplierId)}`)).supplier);
        const fromOrder = state.bill.receipts.filter((r) => String(r.purchaseOrderId) === String(order.id));
        if (fromOrder.length) {
          fromOrder.forEach((r) => { r.picked = true; });
          $("billGoods").value = "receipts";
          $("billReceipts").innerHTML = receiptsHtml();
          await fillFromReceipts();
        } else {
          const products = await erpBuy.productsOf(order.items.map((l) => l.productId));
          billLines.set(order.items.filter((l) => !l.productId || l.leftQty > 0).map((l) => ({
            ...erpBuy.editorLine(l, products.get(String(l.productId))), quantity: String(l.productId ? l.leftQty : l.quantity), poLineId: l.productId ? l.id : undefined, fixedUnit: Boolean(l.productId),
          })));
        }
        if (order.godownId) $("billGodown").value = order.godownId;
      } else if (receiptId) {
        const receipt = await crmApi(`/erp/goods-receipts/${encodeURIComponent(receiptId)}`);
        await setBillSupplier((await crmApi(`/erp/suppliers/${encodeURIComponent(receipt.supplierId)}`)).supplier);
        state.bill.receipts.forEach((r) => { r.picked = String(r.id) === String(receipt.id); });
        $("billGoods").value = "receipts";
        $("billReceipts").innerHTML = receiptsHtml();
        await fillFromReceipts();
      } else if (supplierId) {
        await setBillSupplier((await crmApi(`/erp/suppliers/${encodeURIComponent(supplierId)}`)).supplier);
      }
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
    billGoodsMode();
    $("billModal").classList.add("open");
    (state.bill.supplier ? $("billNo") : $("billSupplier")).focus();
  }

  erpBuy.supplierPicker($("billSupplier"), $("billSupplierList"), (supplier) => setBillSupplier(supplier));
  $("billGoods").addEventListener("change", billGoodsMode);
  $("billDate").addEventListener("change", setBillDue);
  $("billDue").addEventListener("change", () => { state.bill.dueTouched = true; });
  for (const id of ["billTax", "billRcm", "billRound"]) $(id).addEventListener(id === "billRound" ? "input" : "change", () => billLines?.totals());
  $("billReceipts").addEventListener("change", async (event) => {
    const box = event.target.closest("[data-receipt]");
    if (!box) return;
    const receipt = state.bill.receipts.find((r) => String(r.id) === box.dataset.receipt);
    if (receipt) receipt.picked = box.checked;
    await fillFromReceipts();
  });

  function billBody() {
    const goods = $("billGoods").value;
    const body = {
      supplierId: state.bill.supplier?.id, supplierInvoiceNo: $("billNo").value.trim(), billDate: $("billDate").value || undefined, dueDate: $("billDue").value || undefined,
      items: billLines.payload(), itcEligible: $("billItc").checked, reverseCharge: $("billRcm").checked, notes: $("billNotes").value.trim(),
      ...(state.bill.order && { purchaseOrderId: state.bill.order.id }),
      ...($("billTax").value && { interState: $("billTax").value === "inter" }),
      ...(roundOffPaise($("billRound")) != null && { roundOffPaise: roundOffPaise($("billRound")) }),
    };
    if (goods === "with") Object.assign(body, { receiveGoods: true, godownId: $("billGodown").value || undefined, receivedOn: $("billReceived").value || undefined });
    if (goods === "receipts") body.goodsReceiptIds = state.bill.receipts.filter((r) => r.picked).map((r) => r.id);
    if (goods !== "with") body.items = body.items.map(({ poLineId, batchNo, expiry, serials, ...line }) => line);
    return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
  }

  $("billForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = billBody();
    const problem = !body.supplierId ? "erp.buy.chooseSupplier" : !body.supplierInvoiceNo ? "erp.bill.noNeeded" : !body.items.length ? "erp.buy.addLines"
      : $("billGoods").value === "receipts" && !body.goodsReceiptIds.length ? "erp.bill.pickReceipts" : "";
    if (problem) {
      $("billError").textContent = t(problem);
      $("billError").hidden = false;
      return;
    }
    $("billSave").disabled = true;
    try {
      const bill = await crmApi("/erp/purchase-bills", jsonRequest("POST", body));
      $("billModal").classList.remove("open");
      showToast(t("erp.bill.made", { number: bill.number, total: money(bill.payablePaise) }), "success");
      for (const warning of bill.warnings || []) showToast(warning.message, "warning");
      if (state.tab !== "bills") setTab("bills");
      else await load();
      openWindow(bill.id);
    } catch (error) {
      $("billError").textContent = apiErrorMessage(error, t("erp.bill.failed"));
      $("billError").hidden = false;
    } finally {
      $("billSave").disabled = false;
    }
  });

  // --- a payment ---------------------------------------------------------------------------------------------
  function payBillsHtml() {
    if (!state.pay.supplier) return `<p class="settings-hint">${escapeHtml(t("erp.buy.chooseSupplier"))}</p>`;
    if (!state.pay.bills.length) return `<p class="settings-hint">${escapeHtml(t(state.pay.opening ? "erp.pay.onlyOpening" : "erp.pay.noBills"))}</p>`;
    return state.pay.bills.map((b) => `<label class="erp-check buy-check"><input type="checkbox" data-pay-bill="${escapeHtml(b.id)}"${b.picked ? " checked" : ""} />
      <span><b translate="no">${escapeHtml(b.number)}</b>${b.supplierInvoiceNo ? ` (${escapeHtml(b.supplierInvoiceNo)})` : ""} · ${escapeHtml(money(b.duePaise))} · <small class="${late(b.dueDate) ? "is-out" : ""}">${escapeHtml(t("erp.bill.dueOn", { date: erpFmt.day(b.dueDate) }))}</small></span></label>`).join("");
  }
  function payAmountFromBills() {
    if (state.pay.amountTouched) return;
    const picked = state.pay.bills.filter((b) => b.picked).reduce((sum, b) => sum + b.duePaise, 0);
    $("payAmount").value = picked ? erpBuy.inputRupees(picked) : "";
  }
  async function setPaySupplier(supplier, pickBillId = "") {
    state.pay.supplier = supplier;
    state.pay.bills = [];
    state.pay.opening = 0;
    $("paySupplier").value = supplier?.name || "";
    $("paySupplierHint").textContent = "";
    if (supplier) {
      try {
        const data = await crmApi(`/erp/suppliers/${encodeURIComponent(supplier.id)}`);
        state.pay.bills = data.dueBills.map((b) => ({ ...b, picked: String(b.id) === String(pickBillId) }));
        state.pay.opening = data.supplier.openingDuePaise;
        const s = data.supplier;
        $("paySupplierHint").textContent = [
          s.duePaise ? t("erp.buy.owe", { amount: money(s.duePaise) }) : t("erp.pay.nothingDue"),
          s.creditPaise ? t("erp.sup.ahead", { amount: money(s.creditPaise) }) : "",
          [s.bank.upiId, s.bank.accountNumber && `${s.bank.accountNumber} ${s.bank.ifsc}`].filter(Boolean).join(" · "),
        ].filter(Boolean).join(" · ");
      } catch {
        state.pay.bills = [];
      }
    }
    $("payBills").innerHTML = payBillsHtml();
    payAmountFromBills();
  }
  async function openPayment({ supplierId, billId } = {}) {
    state.pay = { supplier: null, bills: [], amountTouched: false, opening: 0, fromBill: billId || "" };
    $("payAmount").value = "";
    $("payDate").value = today();
    $("payDate").max = today();
    $("payMode").value = "bank";
    $("payRef").value = "";
    $("payNotes").value = "";
    $("payError").hidden = true;
    await setPaySupplier(null);
    if (supplierId) {
      try {
        await setPaySupplier((await crmApi(`/erp/suppliers/${encodeURIComponent(supplierId)}`)).supplier, billId);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
      }
    }
    $("payModal").classList.add("open");
    (state.pay.supplier ? $("payAmount") : $("paySupplier")).focus();
  }
  erpBuy.supplierPicker($("paySupplier"), $("paySupplierList"), (supplier) => setPaySupplier(supplier));
  $("payAmount").addEventListener("input", () => { state.pay.amountTouched = $("payAmount").value !== ""; });
  $("payBills").addEventListener("change", (event) => {
    const box = event.target.closest("[data-pay-bill]");
    const bill = box && state.pay.bills.find((b) => String(b.id) === box.dataset.payBill);
    if (!bill) return;
    bill.picked = box.checked;
    payAmountFromBills();
  });
  $("payForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const amountPaise = erpBuy.toPaise($("payAmount").value);
    const problem = !state.pay.supplier ? "erp.buy.chooseSupplier" : !(amountPaise > 0) ? "erp.pay.amountNeeded" : "";
    if (problem) {
      $("payError").textContent = t(problem);
      $("payError").hidden = false;
      return;
    }
    $("paySave").disabled = true;
    try {
      const payment = await crmApi("/erp/supplier-payments", jsonRequest("POST", {
        supplierId: state.pay.supplier.id, amountPaise, paidOn: $("payDate").value || undefined, mode: $("payMode").value, reference: $("payRef").value.trim(),
        billIds: state.pay.bills.filter((b) => b.picked).map((b) => b.id), notes: $("payNotes").value.trim(),
      }));
      $("payModal").classList.remove("open");
      showToast(t("erp.pay.made", { number: payment.number, settled: settledText(payment) || money(payment.amountPaise) }), "success");
      if (state.pay.fromBill) openWindow(state.pay.fromBill);
      load();
    } catch (error) {
      $("payError").textContent = apiErrorMessage(error, t("erp.pay.failed"));
      $("payError").hidden = false;
    } finally {
      $("paySave").disabled = false;
    }
  });

  // --- a debit note ------------------------------------------------------------------------------------------
  let noteLines = null;
  const noteBill = () => state.note.bills.find((b) => String(b.id) === $("dnBill").value) || null;
  const noteInterState = () => (noteBill() ? noteBill().interState : erpBuy.interStateFor(state.ctx, state.note.supplier));

  async function setNoteSupplier(supplier, pickBillId = "") {
    state.note.supplier = supplier;
    state.note.bills = [];
    $("dnSupplier").value = supplier?.name || "";
    $("dnSupplierHint").textContent = supplier ? [supplier.gstin, supplier.state].filter(Boolean).join(" · ") : "";
    if (supplier) {
      try {
        state.note.bills = (await crmApi(`/erp/purchase-bills?kind=bill&limit=100&supplierId=${encodeURIComponent(supplier.id)}`)).items;
      } catch {
        state.note.bills = [];
      }
    }
    $("dnBill").innerHTML = `<option value="">${escapeHtml(t("erp.dn.noBill"))}</option>${state.note.bills.map((b) => erpBuy.opt(b.id, `${b.number}${b.supplierInvoiceNo ? ` (${b.supplierInvoiceNo})` : ""} · ${erpFmt.day(b.billDate)} · ${money(b.payablePaise)}`, String(b.id) === String(pickBillId))).join("")}`;
    noteBillChanged();
  }
  function noteBillChanged() {
    $("dnFill").hidden = !noteBill();
    noteLines?.totals();
  }
  async function openNote({ supplierId, billId } = {}) {
    try {
      state.ctx = await erpBuy.context();
    } catch (error) {
      showToast(erpBuy.blockedText(error), "error");
      return;
    }
    state.note = { supplier: null, bills: [], fromBill: billId || "" };
    $("dnGodown").innerHTML = erpBuy.godownOptions(state.ctx.godowns, state.ctx.godowns.find((g) => g.isDefault)?.id);
    $("dnDate").value = today();
    $("dnDate").max = today();
    $("dnReason").value = "";
    $("dnNotes").value = "";
    $("dnGoods").checked = false;
    $("dnGodownField").hidden = true;
    $("dnError").hidden = true;
    noteLines = erpBuy.lineEditor($("dnLines"), { mode: "note", interState: noteInterState, roundOff: () => state.ctx.roundOff, stock: () => $("dnGoods").checked });
    await setNoteSupplier(null);
    if (supplierId) {
      try {
        await setNoteSupplier((await crmApi(`/erp/suppliers/${encodeURIComponent(supplierId)}`)).supplier, billId);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
      }
    }
    $("dnModal").classList.add("open");
    (state.note.supplier ? $("dnReason") : $("dnSupplier")).focus();
  }
  erpBuy.supplierPicker($("dnSupplier"), $("dnSupplierList"), (supplier) => setNoteSupplier(supplier));
  $("dnBill").addEventListener("change", noteBillChanged);
  $("dnGoods").addEventListener("change", () => {
    $("dnGodownField").hidden = !$("dnGoods").checked;
    noteLines?.refresh();
  });
  $("dnFill").addEventListener("click", async () => {
    const bill = noteBill();
    if (!bill) return;
    try {
      const full = await crmApi(`/erp/purchase-bills/${encodeURIComponent(bill.id)}`);
      const products = await erpBuy.productsOf(full.items.map((l) => l.productId));
      noteLines.set(full.items.map((l) => ({ ...erpBuy.editorLine(l, products.get(String(l.productId))), fixedUnit: Boolean(l.productId) })));
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  });
  $("dnForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const items = noteLines.payload().map((line) => ($("dnGoods").checked ? line : (({ batchNo, expiry, serials, ...rest }) => rest)(line)));
    const problem = !state.note.supplier ? "erp.buy.chooseSupplier" : !items.length ? "erp.buy.addLines" : "";
    if (problem) {
      $("dnError").textContent = t(problem);
      $("dnError").hidden = false;
      return;
    }
    $("dnSave").disabled = true;
    try {
      const note = await crmApi("/erp/debit-notes", jsonRequest("POST", {
        supplierId: state.note.supplier.id, ...(noteBill() && { billId: noteBill().id }), date: $("dnDate").value || undefined, reason: $("dnReason").value.trim(),
        returnsGoods: $("dnGoods").checked, ...($("dnGoods").checked && { godownId: $("dnGodown").value || undefined }), items, notes: $("dnNotes").value.trim(),
      }));
      $("dnModal").classList.remove("open");
      showToast(t("erp.dn.made", { number: note.number, total: money(note.payablePaise) }), "success");
      if (state.tab !== "notes") setTab("notes");
      else await load();
      openWindow(note.id);
    } catch (error) {
      $("dnError").textContent = apiErrorMessage(error, t("erp.dn.failed"));
      $("dnError").hidden = false;
    } finally {
      $("dnSave").disabled = false;
    }
  });

  // --- a bill's (or a debit note's) window ---------------------------------------------------------------------
  function linesHtml(b) {
    const tax = b.interState ? [["igstPaise", "erp.buy.igst"]] : [["cgstPaise", "erp.buy.cgst"], ["sgstPaise", "erp.buy.sgst"]];
    return `<div class="report-table"><table>
      <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.buy.col.rate"))}</th><th class="num">${escapeHtml(t("erp.buy.taxable"))}</th>${tax.map(([, key]) => `<th class="num">${escapeHtml(t(key))}</th>`).join("")}<th class="num">${escapeHtml(t("erp.buy.col.amount"))}</th></tr></thead>
      <tbody>${b.items.map((l) => `<tr>
        <td><b>${escapeHtml(l.name)}</b>${l.hsnSac ? `<small class="erp-sub">${escapeHtml(t("erp.buy.hsnShort", { code: l.hsnSac }))} · ${escapeHtml(`${l.gstRatePct}%`)}</small>` : `<small class="erp-sub">${escapeHtml(`${l.gstRatePct}%`)}</small>`}</td>
        <td class="num">${escapeHtml(erpFmt.qty(l.quantity))} ${escapeHtml(l.unit)}</td>
        <td class="num">${escapeHtml(money(l.unitPricePaise))}${l.discountValue ? `<small class="erp-sub">${escapeHtml(t("erp.buy.discShort", { pct: l.discountValue }))}</small>` : ""}</td>
        <td class="num">${escapeHtml(money(l.taxablePaise))}</td>
        ${tax.map(([field]) => `<td class="num">${escapeHtml(money(l[field]))}</td>`).join("")}
        <td class="num">${escapeHtml(money(l.totalPaise))}</td>
      </tr>`).join("")}</tbody>
    </table></div>
    <div class="buy-totals buy-totals--window">${erpBuy.totalsHtml({ discount: 0, taxable: b.totals.taxablePaise, cgst: b.totals.cgstPaise, sgst: b.totals.sgstPaise, igst: b.totals.igstPaise, roundOff: b.totals.roundOffPaise, grand: b.totals.grandTotalPaise, payable: b.payablePaise }, b.interState, { reverseCharge: b.reverseCharge })}</div>`;
  }

  function billWindowHtml(b) {
    const isBill = b.kind === "bill";
    const live = b.status !== "cancelled";
    const list = (items, line) => (items.length ? `<ul class="erp-list buy-list">${items.map(line).join("")}</ul>` : "");
    return `
      <div class="erp-item-actions">
        ${isBill && live && b.duePaise && may("create") ? `<button class="btn btn-primary btn-sm" type="button" data-pay><i class="fa-solid fa-money-bill-transfer"></i> ${escapeHtml(t("erp.payables.pay"))}</button>` : ""}
        ${isBill && live && may("create") ? `<button class="btn btn-outline btn-sm" type="button" data-note><i class="fa-solid fa-rotate-left"></i> ${escapeHtml(t("erp.dn.new"))}</button>` : ""}
        ${isBill && live && may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-details>${escapeHtml(t("erp.bill.editDetails"))}</button>` : ""}
        <a class="btn btn-outline btn-sm" href="erp-suppliers.html?id=${encodeURIComponent(b.supplierId)}">${escapeHtml(t("erp.bill.openSupplier"))}</a>
        ${live && may("delete") ? `<button class="btn btn-outline btn-sm" type="button" data-cancel>${escapeHtml(t(isBill ? "erp.bill.cancel" : "erp.dn.cancel"))}</button>` : ""}
      </div>
      ${!live ? `<p class="erp-missing">${escapeHtml(t("erp.bill.cancelledNote", { date: erpFmt.day(b.cancelledAt), reason: b.cancelReason || "—" }))}</p>` : ""}
      <form class="buy-details" id="billDetails" hidden novalidate>
        <div class="field-row">
          <div class="field"><label for="bdNo">${escapeHtml(t("erp.bill.no"))}</label><input id="bdNo" type="text" maxlength="40" value="${escapeHtml(b.supplierInvoiceNo)}" /></div>
          <div class="field"><label for="bdDue">${escapeHtml(t("erp.bill.due"))}</label><input id="bdDue" type="date" value="${escapeHtml((b.dueDate || "").slice(0, 10))}" /></div>
        </div>
        <label class="erp-check buy-check"><input type="checkbox" id="bdItc"${b.itcEligible ? " checked" : ""} /> <span>${escapeHtml(t("erp.bill.itc"))}</span></label>
        <div class="field"><label for="bdNotes">${escapeHtml(t("erp.sup.notes"))}</label><textarea id="bdNotes" rows="2" maxlength="1000">${escapeHtml(b.notes)}</textarea></div>
        <div class="data-actions"><button class="btn btn-primary btn-sm" type="submit">${escapeHtml(t("common.save"))}</button></div>
      </form>
      <div class="stat-grid buy-mini">
        ${kpi(t(isBill ? "erp.bill.col.toPay" : "erp.dn.setOff"), money(isBill ? b.duePaise : b.debitedPaise), isBill ? t("erp.bill.paidSub", { paid: money(b.paidPaise), debited: money(b.debitedPaise) }) : t("erp.dn.leftSub", { left: money(Math.max(b.payablePaise - b.debitedPaise, 0)) }), isBill && b.duePaise && late(b.dueDate) ? "danger" : "")}
        ${kpi(t("erp.bill.inputTax"), money(b.totals.taxPaise), t(b.itcEligible ? "erp.bill.itcYes" : "erp.bill.itcNo"))}
        ${isBill ? kpi(t("erp.bill.due"), b.dueDate ? erpFmt.day(b.dueDate) : "—", b.reverseCharge ? t("erp.bill.rcmShort") : "") : kpi(t("erp.dn.bill"), b.against ? b.against.number : t("erp.dn.noBill"), b.returnsGoods ? t("erp.dn.goodsBack") : "")}
      </div>
      ${linesHtml(b)}
      ${!isBill && b.reason ? `<h4 class="erp-item-h">${escapeHtml(t("erp.dn.reason"))}</h4><p class="buy-text">${escapeHtml(b.reason)}</p>` : ""}
      ${b.notes ? `<h4 class="erp-item-h">${escapeHtml(t("erp.sup.notes"))}</h4><p class="buy-text">${escapeHtml(b.notes)}</p>` : ""}
      ${isBill ? `<h4 class="erp-item-h">${escapeHtml(t("erp.bill.payments"))}</h4>
        ${list(b.payments, (p) => `<li><span><b translate="no">${escapeHtml(p.number)}</b> <small>${escapeHtml([erpFmt.day(p.paidAt), t(`erp.pay.mode.${p.mode}`), p.reference].filter(Boolean).join(" · "))}</small></span><span class="erp-list__right">${escapeHtml(money(p.amountPaise))}</span></li>`) || `<p class="erp-empty">${escapeHtml(t("erp.bill.noPayments"))}</p>`}
        ${b.debitNotes.length ? `<h4 class="erp-item-h">${escapeHtml(t("erp.dn.tab"))}</h4>${list(b.debitNotes, (n) => `<li><span><a href="erp-bills.html?tab=notes&id=${encodeURIComponent(n.id)}"><b>${escapeHtml(n.number)}</b></a> <small>${escapeHtml([erpFmt.day(n.date), n.reason].filter(Boolean).join(" · "))}</small></span><span class="erp-list__right">${escapeHtml(money(n.payablePaise))} ${erpBuy.badge("debit_note", n.status)}</span></li>`)}` : ""}
        <h4 class="erp-item-h">${escapeHtml(t("nav.erpGrn"))}</h4>
        ${list(b.receipts, (r) => `<li><span><a href="erp-grn.html?id=${encodeURIComponent(r.id)}"><b>${escapeHtml(r.number)}</b></a> <small>${escapeHtml([erpFmt.day(r.receivedAt), r.madeByBill ? t("erp.bill.cameWith") : ""].filter(Boolean).join(" · "))}</small></span><span class="erp-list__right">${escapeHtml(money(r.valuePaise))} ${erpBuy.badge("grn", r.status)}</span></li>`) || `<p class="erp-empty">${escapeHtml(t("erp.bill.noGoods"))}</p>`}
        ${b.purchaseOrder ? `<p class="report-note">${escapeHtml(t("erp.bill.fromOrder"))} <a href="erp-purchase-orders.html?id=${encodeURIComponent(b.purchaseOrder.id)}">${escapeHtml(b.purchaseOrder.number)}</a></p>` : ""}` : ""}`;
  }

  async function openWindow(id) {
    try {
      const b = await crmApi(`/erp/purchase-bills/${encodeURIComponent(id)}`);
      state.open = b;
      $("billWinTitle").textContent = `${b.number} · ${b.supplier.name}`;
      $("billWinFacts").innerHTML = [
        escapeHtml(b.kind === "bill" ? t("erp.bill.facts", { no: b.supplierInvoiceNo, date: erpFmt.day(b.billDate), total: money(b.payablePaise) }) : t("erp.dn.facts", { date: erpFmt.day(b.billDate), total: money(b.payablePaise) })),
        escapeHtml(t(b.interState ? "erp.buy.igstShort" : "erp.buy.cgstShort")),
        erpBuy.badge(b.kind === "bill" ? "bill" : "debit_note", b.status),
      ].join(" · ");
      $("billWinBody").innerHTML = billWindowHtml(b);
      $("billWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("billWin").classList.remove("open");
    state.open = null;
  };

  $("billWinBody").addEventListener("click", async (event) => {
    const b = state.open;
    if (!b) return;
    if (event.target.closest("[data-pay]")) {
      closeWindow();
      openPayment({ supplierId: b.supplierId, billId: b.id });
    } else if (event.target.closest("[data-note]")) {
      closeWindow();
      openNote({ supplierId: b.supplierId, billId: b.id });
    } else if (event.target.closest("[data-details]")) {
      $("billDetails").hidden = !$("billDetails").hidden;
    } else if (event.target.closest("[data-cancel]")) {
      const isBill = b.kind === "bill";
      const reason = window.prompt(t(isBill ? "erp.bill.cancelAsk" : "erp.dn.cancelAsk", { number: b.number }), "");
      if (reason === null) return;
      try {
        const done = await crmApi(`/erp/${isBill ? "purchase-bills" : "debit-notes"}/${encodeURIComponent(b.id)}/cancel`, jsonRequest("POST", { reason: reason.trim() }));
        showToast(t(done.freedPaise ? "erp.bill.cancelledFreed" : "erp.bill.cancelledDone", { number: b.number, amount: money(done.freedPaise || 0) }), "success");
        await load();
        openWindow(b.id);
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.bill.failed")), "error");
      }
    }
  });
  $("billWinBody").addEventListener("submit", async (event) => {
    if (event.target.id !== "billDetails" || !state.open) return;
    event.preventDefault();
    try {
      await crmApi(`/erp/purchase-bills/${encodeURIComponent(state.open.id)}`, jsonRequest("PATCH", {
        supplierInvoiceNo: $("bdNo").value.trim(), ...($("bdDue").value && { dueDate: $("bdDue").value }), itcEligible: $("bdItc").checked, notes: $("bdNotes").value.trim(),
      }));
      showToast(t("erp.bill.detailsSaved"), "success");
      await load();
      openWindow(state.open.id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.bill.failed")), "error");
    }
  });

  // --- the page ----------------------------------------------------------------------------------------------
  const CLOSERS = { billModal: () => $("billModal").classList.remove("open"), payModal: () => $("payModal").classList.remove("open"), dnModal: () => $("dnModal").classList.remove("open"), billWin: closeWindow };
  for (const [id, close] of Object.entries(CLOSERS)) {
    const overlay = $(id);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  document.querySelectorAll("[data-bl-tab]").forEach((button) => button.addEventListener("click", () => setTab(button.dataset.blTab)));
  $("blTable").addEventListener("click", async (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
    const pay = event.target.closest("[data-pay-supplier]");
    if (pay) openPayment({ supplierId: pay.dataset.paySupplier });
    const cancel = event.target.closest("[data-cancel-payment]");
    if (!cancel) return;
    const payment = state.items.find((p) => String(p.id) === cancel.dataset.cancelPayment);
    const reason = window.prompt(t("erp.pay.cancelAsk", { number: payment?.number || "" }), "");
    if (reason === null) return;
    try {
      await crmApi(`/erp/supplier-payments/${encodeURIComponent(cancel.dataset.cancelPayment)}/cancel`, jsonRequest("POST", { reason: reason.trim() }));
      showToast(t("erp.pay.cancelledDone", { number: payment?.number || "" }), "success");
      load();
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.pay.failed")), "error");
    }
  });
  $("blTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("blQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  for (const id of ["blStatus", "blFrom", "blTo"]) $(id).addEventListener("change", () => load());
  $("blMore").addEventListener("click", () => load({ more: true }));
  $("blAdd").addEventListener("click", () => {
    if (state.tab === "bills") openBill();
    else if (state.tab === "notes") openNote();
    else openPayment();
  });
  $("blCsv").addEventListener("click", async () => {
    const query = new URLSearchParams();
    if ($("blFrom").value) query.set("from", $("blFrom").value);
    if ($("blTo").value) query.set("to", $("blTo").value);
    try {
      await crmDownload(`/erp/purchase-bills.csv?${query}`, `purchase-register-${today()}.csv`);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  });

  crmI18n.ready.then(() => {
    if (params.get("q")) $("blQ").value = params.get("q");
    setTab(state.tab);
    const id = params.get("id");
    const asked = params.get("new");
    if (id) openWindow(id);
    else if (asked && may("create")) {
      if (asked === "payment") openPayment({ supplierId: params.get("supplier"), billId: params.get("bill") });
      else if (asked === "note") openNote({ supplierId: params.get("supplier"), billId: params.get("bill") });
      else openBill({ supplierId: params.get("supplier"), orderId: params.get("order"), receiptId: params.get("receipt") });
    }
  });
})();
