/**
 * erp-books.js — agreem360 ERP's accounts pages, shared (D160; docs/ERP.md section 7):
 * erpBooks — money with its side (Dr / Cr), the groups' and vouchers' names, the company's ledgers
 * (loaded once a page asks), a ledger picker (typed and suggested), the financial year, a
 * spreadsheet from rows, and the voucher window: its lines, the document it came from, and cancel
 * for one entered by hand.
 * GET /erp/books/ledgers, /erp/books/vouchers/:id; POST /erp/books/vouchers/:id/cancel.
 */
const erpBooks = (() => {
  const { money } = erpBuy;
  const CASH_BANK = ["cash_in_hand", "bank_accounts", "bank_od"];
  const BANK = ["bank_accounts", "bank_od"];
  const TYPES = ["sales", "credit_note", "receipt", "purchase", "debit_note", "payment", "journal", "contra"];
  const member = getCurrentMember() || {};
  let ledgersPromise = null;

  // What this member may do in the accounts (owners and admins all; delete = cancel, with its grant).
  const may = (action) => isOrgManager() || (action === "view" ? true : action === "delete" ? (member.permissions || []).includes("books:delete") : member.role !== "viewer");
  const groupName = (key) => (crmI18n.has(`erp.bk.group.${key}`) ? t(`erp.bk.group.${key}`) : String(key || ""));
  const typeName = (type) => (crmI18n.has(`erp.bk.type.${type}`) ? t(`erp.bk.type.${type}`) : String(type || ""));
  // A balance with its side: ₹1,200.00 Dr, ₹300.00 Cr (debit +, credit −).
  const sideOf = (paise) => (paise > 0 ? t("erp.bk.dr") : paise < 0 ? t("erp.bk.cr") : "");
  const balance = (paise) => {
    const side = sideOf(paise || 0);
    return side ? `${money(Math.abs(paise))} ${side}` : money(0);
  };
  const amount = (paise) => (paise ? money(paise) : "—");
  const isCashOrBank = (ledger) => CASH_BANK.includes(ledger?.group);
  const isBank = (ledger) => BANK.includes(ledger?.group);
  const today = () => erpFmt.indiaToday();
  // The financial year's first day (1 April) of a day, and the month's first day.
  const yearStart = (day = today()) => {
    const [y, m] = day.split("-").map(Number);
    return `${m >= 4 ? y : y - 1}-04-01`;
  };
  const monthStart = (day = today()) => `${day.slice(0, 8)}01`;
  const params = new URLSearchParams(window.location.search);

  // A page could not load: ERP off, no accounts module, or a plain error.
  function blockedText(error) {
    if (error?.status === 403) return t(error.code === "APP_OFF" ? "erp.off.title" : "erp.bk.noAccess");
    return apiErrorMessage(error, t("erp.bk.loadFailed"));
  }
  const loadingHtml = () => `<p class="erp-empty"><i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(t("bulkbar.loading"))}</p>`;
  const emptyHtml = (text) => `<p class="erp-empty">${escapeHtml(text)}</p>`;

  // --- the company's ledgers (the chart of accounts) ---------------------------------------------------
  function ledgers(fresh = false) {
    if (!ledgersPromise || fresh) ledgersPromise = crmApi("/erp/books/ledgers?active=all").catch((error) => { ledgersPromise = null; throw error; });
    return ledgersPromise;
  }
  const forget = () => { ledgersPromise = null; };
  // The ledger a picker holds: the one picked, or the one whose name was typed in full.
  async function ledgerIn(input) {
    const { ledgers: all } = await ledgers();
    if (input.dataset.ledgerId) return all.find((l) => String(l.id) === input.dataset.ledgerId) || null;
    const name = input.value.trim().toLowerCase();
    return (name && all.find((l) => l.active && l.name.toLowerCase() === name)) || null;
  }
  // Options of ledgers for a <select>, in their groups (only: which ones).
  async function ledgerOptions({ only = () => true, selected = "", blank = "" } = {}) {
    const { ledgers: all } = await ledgers();
    const picked = all.filter((l) => l.active && only(l));
    const groups = [...new Set(picked.map((l) => l.group))];
    return `${blank ? `<option value="">${escapeHtml(blank)}</option>` : ""}${groups.map((g) => `<optgroup label="${escapeHtml(groupName(g))}">${picked.filter((l) => l.group === g).map((l) => erpBuy.opt(l.id, l.name, String(l.id) === String(selected))).join("")}</optgroup>`).join("")}`;
  }

  // A ledger typed and picked from what is suggested (active ledgers; only: which ones). The pick
  // is kept on the box (data-ledger-id); onPick(ledger).
  function ledgerPicker(input, list, { only = () => true, onPick = () => {} } = {}) {
    let found = [];
    async function show() {
      const q = input.value.trim().toLowerCase();
      let all = [];
      try {
        all = (await ledgers()).ledgers.filter((l) => l.active && only(l));
      } catch {
        all = [];
      }
      found = q ? all.filter((l) => l.name.toLowerCase().includes(q)) : all;
      if (q) found.sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)));
      found = found.slice(0, 12);
      list.innerHTML = found.length
        ? found.map((l) => `<li role="option"><button type="button" data-ledger-pick="${escapeHtml(l.id)}"><b>${escapeHtml(l.name)}</b> <small>${escapeHtml(groupName(l.group))}</small></button></li>`).join("")
        : `<li class="ee-none">${escapeHtml(t("erp.bk.noLedger"))}</li>`;
      list.hidden = false;
    }
    function pick(ledger) {
      input.value = ledger.name;
      input.dataset.ledgerId = ledger.id;
      list.hidden = true;
      onPick(ledger);
    }
    input.setAttribute("autocomplete", "off");
    input.addEventListener("input", () => {
      delete input.dataset.ledgerId;
      show();
    });
    input.addEventListener("focus", show);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") list.hidden = true;
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (found[0]) pick(found[0]);
    });
    // A click on a suggestion keeps the box's focus, so it is not closed before it counts.
    list.addEventListener("mousedown", (event) => event.preventDefault());
    list.addEventListener("click", (event) => {
      const button = event.target.closest("[data-ledger-pick]");
      const ledger = button && found.find((l) => String(l.id) === button.dataset.ledgerPick);
      if (ledger) pick(ledger);
    });
    input.addEventListener("blur", () => setTimeout(() => { list.hidden = true; }, 200));
    return {
      set(ledger) {
        input.value = ledger ? ledger.name : "";
        if (ledger) input.dataset.ledgerId = ledger.id;
        else delete input.dataset.ledgerId;
      },
    };
  }

  // --- a spreadsheet from rows (the page's own numbers) ----------------------------------------------------
  function downloadCsv(rows, fileName) {
    const cell = (v) => (/[",\n\r]/.test(String(v ?? "")) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""));
    const blob = new Blob([`﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  const rs = (paise) => (Number(paise || 0) / 100).toFixed(2);

  // --- the voucher window ---------------------------------------------------------------------------------
  const SOURCE_LINK = {
    purchase_bill: (s) => `erp-bills.html?id=${encodeURIComponent(s.id)}`,
    debit_note: (s) => `erp-bills.html?id=${encodeURIComponent(s.id)}`,
    supplier_payment: (s) => `erp-bills.html?tab=payments&q=${encodeURIComponent(s.number || "")}`,
  };
  let win = null;
  let open = null;
  let onChange = null;
  let opener = null;

  function buildWindow() {
    win = document.createElement("div");
    win.className = "modal-overlay";
    win.id = "bkVoucherWin";
    win.innerHTML = `
      <div class="modal modal--doc" role="dialog" aria-modal="true" aria-labelledby="bkVwTitle">
        <div class="modal-head">
          <div><h3 id="bkVwTitle"></h3><p class="modal-subtitle erp-item-facts" id="bkVwFacts"></p></div>
          <button class="icon-btn" type="button" data-close aria-label="${escapeHtml(t("common.close"))}"><i class="fa-solid fa-xmark"></i></button>
        </div>
        <div class="modal-body" id="bkVwBody"></div>
      </div>`;
    document.body.appendChild(win);
    win.addEventListener("click", (event) => {
      if (event.target === win || event.target.closest("[data-close]")) closeVoucher();
      else if (event.target.closest("[data-bk-cancel]")) cancelOpen();
    });
    win.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeVoucher();
    });
  }

  function voucherHtml(v) {
    const dr = v.lines.reduce((s, l) => s + l.debitPaise, 0);
    const cr = v.lines.reduce((s, l) => s + l.creditPaise, 0);
    const link = !v.manual && SOURCE_LINK[v.source?.kind] ? SOURCE_LINK[v.source.kind](v.source) : "";
    return `
      ${v.manual && v.status === "posted" && may("delete") ? `<div class="erp-item-actions"><button class="btn btn-outline btn-sm" type="button" data-bk-cancel><i class="fa-solid fa-ban"></i> ${escapeHtml(t("erp.bk.v.cancel"))}</button></div>` : ""}
      ${v.status === "cancelled" ? `<p class="erp-missing">${escapeHtml(t("erp.bk.v.cancelledNote", { date: erpFmt.day(v.cancelledAt), reason: v.cancelReason || "—" }))}</p>` : ""}
      ${v.manual ? "" : `<p class="report-note">${escapeHtml(t("erp.bk.v.fromDoc", { doc: t(`erp.bk.src.${v.source?.kind || "manual"}`), number: v.source?.number || v.number }))}${link ? ` <a href="${escapeHtml(link)}">${escapeHtml(t("erp.bk.v.openDoc"))}</a>` : ""}</p>`}
      <div class="report-table bk-lines-view"><table>
        <thead><tr><th>${escapeHtml(t("erp.bk.col.ledger"))}</th><th class="num">${escapeHtml(t("erp.bk.col.debit"))}</th><th class="num">${escapeHtml(t("erp.bk.col.credit"))}</th></tr></thead>
        <tbody>${v.lines.map((l) => `<tr>
          <td><b>${escapeHtml(l.ledger)}</b>${l.billNumber ? `<small class="erp-sub">${escapeHtml(t("erp.bk.v.bill", { number: l.billNumber }))}</small>` : ""}${l.note ? `<small class="erp-sub">${escapeHtml(l.note)}</small>` : ""}</td>
          <td class="num">${escapeHtml(amount(l.debitPaise))}</td>
          <td class="num">${escapeHtml(amount(l.creditPaise))}</td>
        </tr>`).join("")}</tbody>
        <tfoot><tr class="bk-total"><td>${escapeHtml(t("erp.bk.total"))}</td><td class="num">${escapeHtml(money(dr))}</td><td class="num">${escapeHtml(money(cr))}</td></tr></tfoot>
      </table></div>
      <dl class="buy-facts">
        <dt>${escapeHtml(t("erp.bk.f.narration"))}</dt><dd>${escapeHtml(v.narration || "—")}</dd>
        ${v.reference ? `<dt>${escapeHtml(t("erp.bk.f.reference"))}</dt><dd>${escapeHtml(v.reference)}</dd>` : ""}
        <dt>${escapeHtml(t("erp.bk.v.by"))}</dt><dd>${escapeHtml(v.manual ? v.createdByName || "—" : t("erp.bk.v.byDocument"))}</dd>
      </dl>`;
  }

  async function openVoucher(id, { changed = null } = {}) {
    if (!win) buildWindow();
    opener = document.activeElement;
    onChange = changed;
    try {
      const v = await crmApi(`/erp/books/vouchers/${encodeURIComponent(id)}`);
      open = v;
      document.getElementById("bkVwTitle").textContent = `${v.number} · ${typeName(v.type)}`;
      document.getElementById("bkVwFacts").innerHTML = [
        escapeHtml(erpFmt.day(v.date)), escapeHtml(money(v.totalPaise)),
        `<span class="badge ${v.manual ? "badge-info" : "badge-neutral"}">${escapeHtml(t(v.manual ? "erp.bk.v.manual" : "erp.bk.v.auto"))}</span>`,
        v.status === "cancelled" ? `<span class="badge badge-danger">${escapeHtml(t("erp.bk.v.cancelled"))}</span>` : "",
      ].filter(Boolean).join(" · ");
      document.getElementById("bkVwBody").innerHTML = voucherHtml(v);
      win.classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.bk.loadFailed")), "error");
    }
  }
  function closeVoucher() {
    win?.classList.remove("open");
    open = null;
    if (opener?.focus) opener.focus();
  }
  async function cancelOpen() {
    const v = open;
    if (!v) return;
    const reason = window.prompt(t("erp.bk.v.cancelAsk", { number: v.number }), "");
    if (reason === null) return;
    try {
      await crmApi(`/erp/books/vouchers/${encodeURIComponent(v.id)}/cancel`, jsonRequest("POST", { reason: reason.trim() }));
      showToast(t("erp.bk.v.cancelledDone", { number: v.number }), "success");
      const after = onChange;
      await openVoucher(v.id, { changed: after });
      if (after) await after();
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.bk.v.failed")), "error");
    }
  }

  // A modal of the page: closed by its × or Cancel, a click outside, or Escape.
  function modal(overlay, close) {
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }

  return {
    TYPES, CASH_BANK, money, may, groupName, typeName, sideOf, balance, amount, isCashOrBank, isBank, today, yearStart, monthStart, params,
    blockedText, loadingHtml, emptyHtml, ledgers, forget, ledgerIn, ledgerOptions, ledgerPicker, downloadCsv, rs, openVoucher, closeVoucher, modal,
  };
})();
