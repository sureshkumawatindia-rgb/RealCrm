/**
 * erp-suppliers.js — agreem360 ERP → Suppliers (D158; docs/ERP.md section 5): the businesses the
 * company buys from (one may also be a CRM contact), what is owed to each and what was paid ahead,
 * a supplier's window (bills to pay, orders still to come, the ledger with the running balance) and
 * its details; adding, editing and archiving. GET/POST /erp/suppliers, GET/PATCH /erp/suppliers/:id,
 * GET /erp/suppliers/:id/ledger.
 */
(function erpSuppliers() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  // reopen: the supplier whose window the form was opened from (it opens again when the form closes).
  const state = { page: 1, items: [], editing: null, contactId: null, open: null, reopen: null, timer: null, states: [] };
  const { money, may } = erpBuy;

  const kpi = (label, value, sub = "", cls = "") => `<div class="stat-card ${cls}"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(String(value))}</div><div class="report-note">${escapeHtml(sub)}</div></div>`;
  const dueText = (s) => (s.balancePaise > 0 ? money(s.balancePaise) : s.balancePaise < 0 ? t("erp.sup.ahead", { amount: money(-s.balancePaise) }) : "—");

  function renderList(data) {
    $("supKpis").innerHTML = [
      kpi(t("erp.sup.kpi.suppliers"), data.totals.suppliers.toLocaleString("en-IN"), t("erp.sup.kpi.suppliersSub")),
      kpi(t("erp.sup.kpi.due"), money(data.totals.duePaise), t("erp.sup.kpi.dueSub"), data.totals.duePaise ? "warning" : ""),
      kpi(t("erp.sup.kpi.ahead"), money(data.totals.creditPaise), t("erp.sup.kpi.aheadSub")),
    ].join("");
    $("supTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.sup.col.name"))}</th><th>${escapeHtml(t("erp.sup.col.contact"))}</th><th>${escapeHtml(t("erp.sup.gstin"))}</th><th class="num">${escapeHtml(t("erp.sup.col.credit"))}</th><th class="num">${escapeHtml(t("erp.sup.col.balance"))}</th></tr></thead>
          <tbody>${state.items.map((s) => `<tr data-open="${escapeHtml(s.id)}" tabindex="0"${s.active ? "" : ' class="is-undone"'}>
            <td><b>${escapeHtml(s.name)}</b>${s.city || s.state ? `<small class="erp-sub">${escapeHtml([s.city, s.state].filter(Boolean).join(", "))}</small>` : ""}${s.active ? "" : ` <span class="badge badge-neutral">${escapeHtml(t("erp.godown.archived"))}</span>`}</td>
            <td>${escapeHtml(s.contactPerson || "—")}${s.phone ? `<small class="erp-sub" translate="no">${escapeHtml(s.phone)}</small>` : ""}</td>
            <td translate="no">${escapeHtml(s.gstin || "—")}</td>
            <td class="num">${escapeHtml(s.creditDays ? t("erp.sup.days", { n: s.creditDays }) : "—")}</td>
            <td class="num${s.balancePaise > 0 ? " is-out" : ""}">${escapeHtml(dueText(s))}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("supQ").value.trim() || $("supStatus").value !== "active" ? "erp.sup.noneFound" : "erp.sup.empty"))}</p>`;
    $("supMore").hidden = !data.pagination.hasNextPage;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const params = new URLSearchParams({ status: $("supStatus").value, page: String(state.page), limit: String(LIMIT) });
    if ($("supQ").value.trim()) params.set("q", $("supQ").value.trim());
    try {
      const data = await crmApi(`/erp/suppliers?${params}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data);
    } catch (error) {
      $("supTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("supAdd").hidden = true;
    }
  }

  // --- the form ------------------------------------------------------------------------------------
  const FIELDS = { supName: "name", supPerson: "contactPerson", supPhone: "phone", supGstin: "gstin", supEmail: "email", supAddress: "address", supCity: "city", supPin: "postalCode", supNotes: "notes" };
  const BANK = { supAccName: "accountName", supAccNo: "accountNumber", supIfsc: "ifsc", supUpi: "upiId" };

  async function statesReady() {
    if (!state.states.length) state.states = await crmApi("/pricing/states").catch(() => []);
    return state.states;
  }
  function stateOptions(selected) {
    return `<option value="">${escapeHtml(t("erp.sup.stateNone"))}</option>${state.states.map((s) => erpBuy.opt(s.code, `${s.name} (${s.code})`, s.code === selected)).join("")}`;
  }

  async function openForm(supplier = null) {
    await statesReady();
    state.editing = supplier;
    state.contactId = null;
    $("supFormTitle").textContent = t(supplier ? "erp.sup.edit" : "erp.sup.add");
    $("supFromField").hidden = Boolean(supplier);
    $("supFrom").value = "";
    $("supFromHint").hidden = true;
    for (const [id, key] of Object.entries(FIELDS)) $(id).value = supplier?.[key] || "";
    for (const [id, key] of Object.entries(BANK)) $(id).value = supplier?.bank?.[key] || "";
    $("supState").innerHTML = stateOptions(supplier?.stateCode || "");
    $("supCredit").value = supplier?.creditDays || "";
    const opening = supplier?.openingBalancePaise || 0;
    $("supOpening").value = opening ? Math.abs(opening) / 100 : "";
    $("supOpeningSide").value = opening < 0 ? "ahead" : "owe";
    $("supError").hidden = true;
    $("supModal").classList.add("open");
    $("supName").focus();
  }
  function closeForm() {
    $("supModal").classList.remove("open");
    if (!state.reopen) return;
    const id = state.reopen;
    state.reopen = null;
    openWindow(id);
  }

  // A GSTIN's first two digits are the state.
  $("supGstin").addEventListener("input", () => {
    const code = $("supGstin").value.trim().slice(0, 2);
    if (/^\d{2}$/.test(code) && state.states.some((s) => s.code === code)) $("supState").value = code;
  });

  function bodyOf() {
    const body = {};
    for (const [id, key] of Object.entries(FIELDS)) body[key] = $(id).value.trim();
    body.gstin = body.gstin.toUpperCase();
    body.stateCode = $("supState").value;
    body.creditDays = Number($("supCredit").value) || 0;
    const opening = erpBuy.toPaise($("supOpening").value) || 0;
    body.openingBalancePaise = $("supOpeningSide").value === "ahead" ? -opening : opening;
    body.bank = Object.fromEntries(Object.entries(BANK).map(([id, key]) => [key, $(id).value.trim()]));
    if (body.bank.ifsc) body.bank.ifsc = body.bank.ifsc.toUpperCase();
    if (!state.editing && state.contactId) body.contactId = state.contactId;
    return body;
  }

  $("supForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = bodyOf();
    if (!body.name) {
      $("supError").textContent = t("erp.sup.nameNeeded");
      $("supError").hidden = false;
      return;
    }
    $("supSave").disabled = true;
    try {
      const saved = state.editing
        ? await crmApi(`/erp/suppliers/${encodeURIComponent(state.editing.id)}`, jsonRequest("PATCH", body))
        : await crmApi("/erp/suppliers", jsonRequest("POST", body));
      closeForm();
      showToast(t(state.editing ? "erp.sup.saved" : "erp.sup.added", { name: saved.name }), "success");
      await load();
    } catch (error) {
      $("supError").textContent = apiErrorMessage(error, t("erp.sup.failed"));
      $("supError").hidden = false;
    } finally {
      $("supSave").disabled = false;
    }
  });

  // A CRM contact fills the form (and stays linked to the supplier).
  erpBuy.suggest($("supFrom"), $("supFromList"), {
    search: async (q) => {
      const data = await crmApi(`/contacts?limit=8&q=${encodeURIComponent(q)}`);
      return (Array.isArray(data) ? data : data.items || []).map((c) => ({
        id: c.id, contact: c, html: `<b>${escapeHtml(c.company || c.name)}</b> <small>${escapeHtml([c.company ? c.name : "", c.city, c.gstin].filter(Boolean).join(" · "))}</small>`,
      }));
    },
    pick: (id, item) => {
      const c = item.contact;
      state.contactId = String(c.id);
      $("supFrom").value = c.company || c.name;
      $("supName").value = c.company || c.name || "";
      $("supPerson").value = c.company ? c.name || "" : "";
      if (c.phone && !String(c.phone).includes("•")) $("supPhone").value = c.phone;
      $("supEmail").value = c.email || "";
      $("supGstin").value = c.gstin || "";
      $("supCity").value = c.city || "";
      $("supAddress").value = c.address || "";
      $("supState").value = (c.gstin || "").slice(0, 2) || c.stateCode || "";
      $("supFromHint").textContent = t("erp.sup.fromLinked", { name: c.company || c.name });
      $("supFromHint").hidden = false;
    },
  });

  // --- a supplier's window -----------------------------------------------------------------------------
  function ledgerHtml(ledger) {
    if (!ledger.entries.length) return `<p class="erp-empty">${escapeHtml(t("erp.sup.noLedger"))}</p>`;
    const KIND = { bill: "erp.sup.kind.bill", debit_note: "erp.sup.kind.debit_note", payment: "erp.sup.kind.payment" };
    // A payment's mode in the page's own language (the server's detail is English).
    const detailOf = (e) => (e.kind === "payment" ? [t(`erp.pay.mode.${e.mode}`), e.reference].filter(Boolean).join(" · ") : e.detail);
    const href = (e) => (e.kind === "payment" ? `erp-bills.html?tab=payments&q=${encodeURIComponent(e.number)}` : `erp-bills.html?id=${encodeURIComponent(e.id)}`);
    return `<div class="report-table"><table>
      <thead><tr><th>${escapeHtml(t("erp.col.date"))}</th><th>${escapeHtml(t("erp.sup.col.doc"))}</th><th class="num">${escapeHtml(t("erp.sup.col.owed"))}</th><th class="num">${escapeHtml(t("erp.sup.col.settled"))}</th><th class="num">${escapeHtml(t("erp.sup.col.balance"))}</th></tr></thead>
      <tbody>
        ${ledger.openingPaise ? `<tr><td>—</td><td>${escapeHtml(t("erp.sup.openingRow"))}</td><td class="num"></td><td class="num"></td><td class="num">${escapeHtml(money(ledger.openingPaise))}</td></tr>` : ""}
        ${ledger.entries.map((e) => `<tr>
          <td>${escapeHtml(erpFmt.day(e.at))}</td>
          <td><a href="${href(e)}">${escapeHtml(t(KIND[e.kind]))} ${escapeHtml(e.number)}</a>${detailOf(e) ? `<small class="erp-sub">${escapeHtml(detailOf(e))}</small>` : ""}</td>
          <td class="num">${e.owedPaise ? escapeHtml(money(e.owedPaise)) : ""}</td>
          <td class="num">${e.settledPaise ? escapeHtml(money(e.settledPaise)) : ""}</td>
          <td class="num">${escapeHtml(money(e.balancePaise))}</td>
        </tr>`).join("")}
      </tbody>
    </table></div>`;
  }

  function windowHtml(data, ledger) {
    const s = data.supplier;
    const id = encodeURIComponent(s.id);
    const digits = String(s.phone || "").replace(/\D/g, "");
    const today = erpFmt.indiaToday();
    return `
      <div class="erp-item-actions">
        ${s.active && may("create") ? `<a class="btn btn-primary btn-sm" href="erp-purchase-orders.html?new=1&supplier=${id}"><i class="fa-solid fa-file-signature"></i> ${escapeHtml(t("erp.po.new"))}</a>
          <a class="btn btn-outline btn-sm" href="erp-bills.html?new=bill&supplier=${id}"><i class="fa-solid fa-file-invoice-dollar"></i> ${escapeHtml(t("erp.bill.new"))}</a>` : ""}
        ${may("create") ? `<a class="btn btn-outline btn-sm" href="erp-bills.html?new=payment&supplier=${id}"><i class="fa-solid fa-money-bill-transfer"></i> ${escapeHtml(t("erp.pay.new"))}</a>` : ""}
        ${digits ? `<a class="btn btn-outline btn-sm" href="https://wa.me/${digits}" target="_blank" rel="noopener"><i class="fa-brands fa-whatsapp"></i> ${escapeHtml(t("erp.sup.whatsapp"))}</a>` : ""}
        ${may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-edit>${escapeHtml(t("erp.sup.edit"))}</button>
          <button class="btn btn-outline btn-sm" type="button" data-archive="${s.active ? "1" : "0"}">${escapeHtml(t(s.active ? "erp.godown.archive" : "erp.godown.restore"))}</button>` : ""}
      </div>
      <div class="stat-grid buy-mini">
        ${kpi(t("erp.sup.kpi.due"), money(s.duePaise), s.openingDuePaise ? t("erp.sup.openingDue", { amount: money(s.openingDuePaise) }) : "", s.duePaise ? "warning" : "")}
        ${kpi(t("erp.sup.kpi.ahead"), money(s.creditPaise), t("erp.sup.aheadSub"))}
        ${kpi(t("erp.sup.col.credit"), s.creditDays ? t("erp.sup.days", { n: s.creditDays }) : t("erp.sup.cash"))}
      </div>
      <h4 class="erp-item-h">${escapeHtml(t("erp.sup.dueBills"))}</h4>
      ${data.dueBills.length ? `<ul class="erp-list buy-list">${data.dueBills.map((b) => `<li>
        <span><a href="erp-bills.html?id=${encodeURIComponent(b.id)}"><b>${escapeHtml(b.number)}</b></a> <small>${escapeHtml([b.supplierInvoiceNo, erpFmt.day(b.billDate)].filter(Boolean).join(" · "))}</small></span>
        <span class="erp-list__right">${escapeHtml(money(b.duePaise))} <small class="${b.dueDate && b.dueDate.slice(0, 10) < today ? "is-out" : ""}">${escapeHtml(t("erp.bill.dueOn", { date: erpFmt.day(b.dueDate) }))}</small></span>
      </li>`).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.sup.noDue"))}</p>`}
      <h4 class="erp-item-h">${escapeHtml(t("erp.sup.openOrders"))}</h4>
      ${data.openOrders.length ? `<ul class="erp-list buy-list">${data.openOrders.map((o) => `<li>
        <span><a href="erp-purchase-orders.html?id=${encodeURIComponent(o.id)}"><b>${escapeHtml(o.number)}</b></a> <small>${escapeHtml(erpFmt.day(o.orderDate))}</small></span>
        <span class="erp-list__right">${escapeHtml(money(o.totalPaise))} ${erpBuy.badge("po", o.status)}</span>
      </li>`).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.sup.noOrders"))}</p>`}
      <h4 class="erp-item-h">${escapeHtml(t("erp.sup.ledger"))}</h4>
      ${ledgerHtml(ledger)}
      <h4 class="erp-item-h">${escapeHtml(t("erp.sup.details"))}</h4>
      <dl class="buy-facts">
        <dt>${escapeHtml(t("erp.sup.gstin"))}</dt><dd translate="no">${escapeHtml(s.gstin || "—")}${s.state ? ` · ${escapeHtml(s.state)}` : ""}</dd>
        <dt>${escapeHtml(t("erp.sup.person"))}</dt><dd>${escapeHtml(s.contactPerson || "—")}</dd>
        <dt>${escapeHtml(t("erp.sup.phone"))}</dt><dd translate="no">${escapeHtml(s.phone || "—")}</dd>
        <dt>${escapeHtml(t("erp.sup.email"))}</dt><dd translate="no">${escapeHtml(s.email || "—")}</dd>
        <dt>${escapeHtml(t("erp.sup.address"))}</dt><dd>${escapeHtml([s.address, s.city, s.postalCode].filter(Boolean).join(", ") || "—")}</dd>
        <dt>${escapeHtml(t("erp.sup.bank"))}</dt><dd translate="no">${escapeHtml([s.bank.accountName, s.bank.accountNumber, s.bank.ifsc, s.bank.upiId].filter(Boolean).join(" · ") || "—")}</dd>
        ${s.notes ? `<dt>${escapeHtml(t("erp.sup.notes"))}</dt><dd>${escapeHtml(s.notes)}</dd>` : ""}
        ${s.contactId ? `<dt>${escapeHtml(t("erp.sup.crm"))}</dt><dd><a href="customer-360.html?id=${encodeURIComponent(s.contactId)}">${escapeHtml(t("erp.sup.crmOpen"))}</a></dd>` : ""}
      </dl>`;
  }

  async function openWindow(id) {
    try {
      const [data, ledger] = await Promise.all([crmApi(`/erp/suppliers/${encodeURIComponent(id)}`), crmApi(`/erp/suppliers/${encodeURIComponent(id)}/ledger`)]);
      state.open = data.supplier;
      $("supWinTitle").textContent = data.supplier.name;
      $("supWinFacts").textContent = [data.supplier.city, data.supplier.gstin, data.supplier.phone].filter(Boolean).join(" · ");
      $("supWinBody").innerHTML = windowHtml(data, ledger);
      $("supWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("supWin").classList.remove("open");
    state.open = null;
  };

  $("supWinBody").addEventListener("click", async (event) => {
    if (event.target.closest("[data-edit]")) {
      const supplier = state.open;
      closeWindow();
      state.reopen = supplier.id;
      openForm(supplier);
      return;
    }
    const archive = event.target.closest("[data-archive]");
    if (!archive) return;
    const active = archive.dataset.archive !== "1";
    try {
      await crmApi(`/erp/suppliers/${encodeURIComponent(state.open.id)}`, jsonRequest("PATCH", { active }));
      showToast(t(active ? "erp.sup.restored" : "erp.sup.archivedDone", { name: state.open.name }), "success");
      await load();
      openWindow(state.open.id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.sup.failed")), "error");
    }
  });

  // --- the page ------------------------------------------------------------------------------------------
  for (const overlay of [$("supModal"), $("supWin")]) {
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) (overlay.id === "supModal" ? closeForm : closeWindow)();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") (overlay.id === "supModal" ? closeForm : closeWindow)();
    });
  }
  $("supTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("supTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("supQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  $("supStatus").addEventListener("change", () => load());
  $("supMore").addEventListener("click", () => load({ more: true }));
  $("supAdd").addEventListener("click", () => openForm());
  $("supAdd").hidden = !may("create");

  crmI18n.ready.then(async () => {
    await load();
    if (erpBuy.params.get("id")) openWindow(erpBuy.params.get("id"));
    else if (erpBuy.params.get("new") && may("create")) openForm();
  });
})();
