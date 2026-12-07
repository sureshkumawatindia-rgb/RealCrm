/**
 * erp-vouchers.js — agreem360 ERP → Accounts → Day book (D160; docs/ERP.md section 7): every voucher
 * of a period, newest first — the sales, credit notes, receipts, purchases, debit notes and payments
 * the documents posted, and the payments, receipts, contras and journals entered here (Dr / Cr lines
 * that must balance); an expense with the GST on its bill. A voucher's window shows its lines; one
 * entered here can be cancelled.
 * GET/POST /erp/books/vouchers, POST /erp/books/expenses.
 */
(function erpVouchers() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const { money, may, params } = erpBooks;
  const TYPES = ["payment", "receipt", "contra", "journal"];
  const EXPENSE_GROUPS = ["indirect_expenses", "direct_expenses", "purchase_accounts", "fixed_assets"];
  const state = { page: 1, items: [], timer: null, type: "payment", lines: [], key: 0, busy: false };
  const plural = (n, key, values = {}) => t(`${key}.${n === 1 ? "one" : "many"}`, { n: Number(n || 0).toLocaleString("en-IN"), ...values });

  // --- the day book -----------------------------------------------------------------------------------
  // Who or what a voucher is about: a payment's debit side (paid to), a receipt's credit (paid by) …;
  // a contra or journal from its credit to its debit. The biggest line of a side speaks for it.
  const MAIN_SIDE = { sales: "dr", credit_note: "cr", receipt: "cr", purchase: "cr", debit_note: "dr", payment: "dr" };
  const biggest = (v, side) => {
    const lines = v.lines.filter((l) => (side === "dr" ? l.debitPaise : l.creditPaise)).sort((a, b) => (side === "dr" ? b.debitPaise - a.debitPaise : b.creditPaise - a.creditPaise));
    return lines[0]?.ledger || "";
  };
  const particulars = (v) => (MAIN_SIDE[v.type] ? biggest(v, MAIN_SIDE[v.type]) : `${biggest(v, "cr")} → ${biggest(v, "dr")}`);

  function renderList(data) {
    const filtered = $("dvQ").value.trim() || $("dvType").value || $("dvCancelled").checked;
    $("dvSum").textContent = data && data.pagination.total ? plural(data.pagination.total, "erp.bk.dv.sum", { total: money(data.totalPaise) }) : "";
    $("dvTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.dn.date"))}</th><th>${escapeHtml(t("erp.bk.col.voucher"))}</th><th>${escapeHtml(t("erp.bk.col.particulars"))}</th><th>${escapeHtml(t("erp.bk.f.narration"))}</th><th class="num">${escapeHtml(t("erp.bk.col.amount"))}</th></tr></thead>
          <tbody>${state.items.map((v) => `<tr data-open="${escapeHtml(v.id)}" tabindex="0"${v.status === "cancelled" ? ' class="is-undone"' : ""}>
            <td>${escapeHtml(erpFmt.day(v.date))}</td>
            <td><b translate="no">${escapeHtml(v.number)}</b><small class="erp-sub">${escapeHtml(erpBooks.typeName(v.type))}${v.status === "cancelled" ? ` · ${escapeHtml(t("erp.bk.v.cancelled"))}` : ""}</small></td>
            <td>${escapeHtml(particulars(v))}</td>
            <td class="bk-narration">${escapeHtml(v.narration || "—")}</td>
            <td class="num">${escapeHtml(money(v.totalPaise))}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : erpBooks.emptyHtml(t(filtered ? "erp.bk.dv.noneFound" : "erp.bk.dv.empty"));
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const query = new URLSearchParams({ page: String(state.page), limit: String(LIMIT), status: $("dvCancelled").checked ? "all" : "posted" });
    if ($("dvType").value) query.set("type", $("dvType").value);
    if ($("dvFrom").value) query.set("from", $("dvFrom").value);
    if ($("dvTo").value) query.set("to", $("dvTo").value);
    if ($("dvQ").value.trim()) query.set("q", $("dvQ").value.trim());
    try {
      const data = await crmApi(`/erp/books/vouchers?${query}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data);
      $("dvMore").hidden = !data.pagination.hasNextPage;
    } catch (error) {
      $("dvTable").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
      $("dvSum").textContent = "";
      $("dvAdd").hidden = true;
      $("dvExpense").hidden = true;
    }
  }

  // --- a voucher entered by hand ------------------------------------------------------------------------
  const ledgerIs = { cash: (l) => l.systemKey === "cash", bank: (l) => l.systemKey === "bank" };
  // A new voucher's lines: a payment pays out of cash, a receipt comes into it, a contra puts cash
  // into the bank; a journal starts empty.
  const START = {
    payment: [["dr", null], ["cr", "cash"]],
    receipt: [["dr", "cash"], ["cr", null]],
    contra: [["dr", "bank"], ["cr", "cash"]],
    journal: [["dr", null], ["cr", null]],
  };
  const sumOf = (side) => state.lines.filter((l) => l.side === side).reduce((s, l) => s + (erpBuy.toPaise(l.amount) || 0), 0);

  function lineHtml(line) {
    return `<tr class="buy-line" data-key="${line.key}">
      <td class="buy-item bk-ledger-cell" data-label="${escapeHtml(t("erp.bk.col.ledger"))}">
        <div class="ee-product"><input type="search" data-f="ledger" maxlength="100" value="${escapeHtml(line.ledgerName)}" placeholder="${escapeHtml(t("erp.bk.dv.ledgerPh"))}" aria-label="${escapeHtml(t("erp.bk.col.ledger"))}" /><ul class="ee-suggest" role="listbox" hidden></ul></div>
      </td>
      <td class="bk-side" data-label="${escapeHtml(t("erp.bk.lg.side"))}"><select data-f="side" aria-label="${escapeHtml(t("erp.bk.lg.side"))}">${erpBuy.opt("dr", t("erp.bk.drLong"), line.side === "dr")}${erpBuy.opt("cr", t("erp.bk.crLong"), line.side === "cr")}</select></td>
      <td class="num" data-label="${escapeHtml(t("erp.bk.col.amountRs"))}"><input type="number" data-f="amount" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(line.amount)}" aria-label="${escapeHtml(t("erp.bk.col.amountRs"))}" /></td>
      <td class="buy-remove"><button type="button" class="icon-btn" data-remove aria-label="${escapeHtml(t("erp.buy.remove"))}"${state.lines.length <= 2 ? " disabled" : ""}><i class="fa-solid fa-xmark"></i></button></td>
    </tr>`;
  }

  function showBalance() {
    const dr = sumOf("dr");
    const cr = sumOf("cr");
    const box = $("dvLines").querySelector("[data-balance]");
    box.classList.toggle("is-off", dr !== cr);
    box.textContent = dr === cr
      ? t("erp.bk.dv.balanced", { dr: money(dr), cr: money(cr) })
      : t("erp.bk.dv.difference", { dr: money(dr), cr: money(cr), diff: money(Math.abs(dr - cr)) });
  }

  function renderLines() {
    const only = state.type === "contra" ? erpBooks.isCashOrBank : () => true;
    $("dvLines").innerHTML = `
      <div class="buy-lines bk-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.bk.col.ledger"))}</th><th>${escapeHtml(t("erp.bk.lg.side"))}</th><th class="num">${escapeHtml(t("erp.bk.col.amountRs"))}</th><th><span class="sr-only">${escapeHtml(t("erp.buy.remove"))}</span></th></tr></thead>
        <tbody data-lines>${state.lines.map(lineHtml).join("")}</tbody>
      </table></div>
      <div class="bk-lines__foot">
        <button type="button" class="btn btn-outline btn-sm" data-add-line><i class="fa-solid fa-plus"></i> ${escapeHtml(t("erp.bk.dv.addLine"))}</button>
        <p class="bk-balance" data-balance role="status"></p>
      </div>`;
    $("dvLines").querySelectorAll("tr.buy-line").forEach((row) => {
      const line = state.lines.find((l) => String(l.key) === row.dataset.key);
      const input = row.querySelector('[data-f="ledger"]');
      if (line.ledgerId) input.dataset.ledgerId = line.ledgerId;
      erpBooks.ledgerPicker(input, row.querySelector(".ee-suggest"), {
        only,
        onPick: (ledger) => {
          line.ledgerId = ledger.id;
          line.ledgerName = ledger.name;
        },
      });
    });
    showBalance();
  }

  function addLine(side, ledger = null) {
    state.key += 1;
    state.lines.push({ key: state.key, side, ledgerId: ledger?.id || "", ledgerName: ledger?.name || "", amount: "", auto: true });
  }

  async function setType(type) {
    state.type = TYPES.includes(type) ? type : "payment";
    document.querySelectorAll("[data-dv-type]").forEach((tab) => {
      const on = tab.dataset.dvType === state.type;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", String(on));
    });
    $("dvTypeHint").textContent = t(`erp.bk.dv.hint.${state.type}`);
    let all = [];
    try {
      all = (await erpBooks.ledgers()).ledgers;
    } catch {
      all = [];
    }
    state.lines = [];
    for (const [side, which] of START[state.type]) addLine(side, which ? all.find(ledgerIs[which]) : null);
    renderLines();
  }

  async function openForm(type = "payment") {
    try {
      await erpBooks.ledgers(true);
    } catch (error) {
      showToast(erpBooks.blockedText(error), "error");
      return;
    }
    $("dvDate").value = erpBooks.today();
    $("dvDate").max = erpBooks.today();
    $("dvRef").value = "";
    $("dvNarration").value = "";
    $("dvError").hidden = true;
    await setType(type);
    $("dvModal").classList.add("open");
    $("dvLines").querySelector('[data-f="ledger"]:placeholder-shown, [data-f="amount"]')?.focus();
  }
  const closeForm = () => $("dvModal").classList.remove("open");

  $("dvModal").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-dv-type]");
    if (tab) setType(tab.dataset.dvType);
    if (event.target.closest("[data-add-line]")) {
      addLine(sumOf("dr") >= sumOf("cr") ? "cr" : "dr");
      renderLines();
      $("dvLines").querySelector(`tr.buy-line[data-key="${state.key}"] [data-f="ledger"]`)?.focus();
    }
    const remove = event.target.closest("[data-remove]");
    if (remove && state.lines.length > 2) {
      state.lines = state.lines.filter((l) => String(l.key) !== remove.closest("tr").dataset.key);
      renderLines();
    }
  });
  $("dvLines").addEventListener("input", (event) => {
    const row = event.target.closest("tr.buy-line");
    const line = row && state.lines.find((l) => String(l.key) === row.dataset.key);
    if (!line) return;
    if (event.target.dataset.f === "ledger") {
      line.ledgerName = event.target.value;
      line.ledgerId = "";
      return;
    }
    if (event.target.dataset.f !== "amount") return;
    line.amount = event.target.value;
    line.auto = false;
    // Two lines: the other one follows, until it is typed in itself.
    if (state.lines.length === 2) {
      const other = state.lines.find((l) => l !== line);
      if (other.auto || other.amount === "") {
        other.amount = line.amount;
        other.auto = true;
        const box = $("dvLines").querySelector(`tr.buy-line[data-key="${other.key}"] [data-f="amount"]`);
        if (box) box.value = other.amount;
      }
    }
    showBalance();
  });
  $("dvLines").addEventListener("change", (event) => {
    const row = event.target.closest("tr.buy-line");
    const line = row && state.lines.find((l) => String(l.key) === row.dataset.key);
    if (!line || event.target.dataset.f !== "side") return;
    line.side = event.target.value;
    showBalance();
  });

  function formError(text) {
    $("dvError").textContent = text;
    $("dvError").hidden = !text;
  }

  $("dvForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.busy) return;
    const lines = [];
    for (const [index, line] of state.lines.entries()) {
      const row = $("dvLines").querySelector(`tr.buy-line[data-key="${line.key}"]`);
      const ledger = await erpBooks.ledgerIn(row.querySelector('[data-f="ledger"]'));
      const paise = erpBuy.toPaise(line.amount);
      if (!ledger && !paise) continue; // an empty line is left out
      if (!ledger) return formError(t("erp.bk.dv.pickLedger", { n: index + 1 }));
      if (!(paise > 0)) return formError(t("erp.bk.dv.needAmount", { n: index + 1 }));
      lines.push({ ledgerId: ledger.id, ...(line.side === "dr" ? { debitPaise: paise } : { creditPaise: paise }) });
    }
    if (lines.length < 2) return formError(t("erp.bk.dv.twoLines"));
    const dr = lines.reduce((s, l) => s + (l.debitPaise || 0), 0);
    const cr = lines.reduce((s, l) => s + (l.creditPaise || 0), 0);
    if (dr !== cr) return formError(t("erp.bk.dv.notBalanced", { diff: money(Math.abs(dr - cr)) }));
    formError("");
    state.busy = true;
    $("dvSave").disabled = true;
    try {
      const voucher = await crmApi("/erp/books/vouchers", jsonRequest("POST", {
        type: state.type, date: $("dvDate").value || undefined, reference: $("dvRef").value.trim(), narration: $("dvNarration").value.trim(), lines,
      }));
      closeForm();
      showToast(t("erp.bk.dv.saved", { number: voucher.number }), "success");
      await load();
    } catch (error) {
      formError(apiErrorMessage(error, t("erp.bk.v.failed")));
    } finally {
      state.busy = false;
      $("dvSave").disabled = false;
    }
  });

  // --- an expense --------------------------------------------------------------------------------------------
  const isExpense = (l) => EXPENSE_GROUPS.includes(l.group);
  // Paid out of cash or bank, or owed (a party, or a liability such as salaries payable).
  const canPay = (l) => erpBooks.isCashOrBank(l) || ["sundry_creditors", "current_liabilities", "provisions", "capital", "loans", "unsecured_loans"].includes(l.group);

  function expenseTotal() {
    const amount = erpBuy.toPaise($("dxAmount").value) || 0;
    const rate = Number($("dxRate").value) || 0;
    const bp = Math.round(rate * 100);
    const roundDiv = (n, d) => Math.floor((2 * n + d) / (2 * d));
    const inter = $("dxInter").checked;
    const igst = inter ? roundDiv(amount * bp, 10000) : 0;
    const half = inter ? 0 : roundDiv(amount * bp, 20000);
    $("dxInterWrap").hidden = !rate;
    $("dxTotal").textContent = amount
      ? (rate ? t(inter ? "erp.bk.exp.totalIgst" : "erp.bk.exp.totalCgst", { amount: money(amount), tax: money(igst + 2 * half), total: money(amount + igst + 2 * half) }) : t("erp.bk.exp.totalNoGst", { total: money(amount) }))
      : "";
  }

  async function openExpense() {
    try {
      await erpBooks.ledgers(true);
      const { ledgers } = await erpBooks.ledgers();
      $("dxLedger").innerHTML = await erpBooks.ledgerOptions({ only: isExpense, blank: t("erp.bk.exp.pick") });
      $("dxFrom").innerHTML = await erpBooks.ledgerOptions({ only: canPay, selected: ledgers.find(ledgerIs.cash)?.id });
    } catch (error) {
      showToast(erpBooks.blockedText(error), "error");
      return;
    }
    for (const id of ["dxAmount", "dxRef", "dxNarration"]) $(id).value = "";
    $("dxRate").value = "0";
    $("dxInter").checked = false;
    $("dxDate").value = erpBooks.today();
    $("dxDate").max = erpBooks.today();
    $("dxError").hidden = true;
    expenseTotal();
    $("dxModal").classList.add("open");
    $("dxLedger").focus();
  }
  const closeExpense = () => $("dxModal").classList.remove("open");
  for (const id of ["dxAmount", "dxRate", "dxInter"]) $(id).addEventListener(id === "dxAmount" ? "input" : "change", expenseTotal);

  $("dxForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const amountPaise = erpBuy.toPaise($("dxAmount").value);
    const problem = !$("dxLedger").value ? "erp.bk.exp.pickNeeded" : !$("dxFrom").value ? "erp.bk.exp.fromNeeded" : !(amountPaise > 0) ? "erp.bk.exp.amountNeeded" : "";
    if (problem) {
      $("dxError").textContent = t(problem);
      $("dxError").hidden = false;
      return;
    }
    $("dxSave").disabled = true;
    try {
      const voucher = await crmApi("/erp/books/expenses", jsonRequest("POST", {
        ledgerId: $("dxLedger").value, paidFromId: $("dxFrom").value, amountPaise, gstRatePct: Number($("dxRate").value) || 0, interState: $("dxInter").checked,
        date: $("dxDate").value || undefined, reference: $("dxRef").value.trim(), narration: $("dxNarration").value.trim(),
      }));
      closeExpense();
      showToast(t("erp.bk.exp.saved", { number: voucher.number, total: money(voucher.totalPaise) }), "success");
      await load();
    } catch (error) {
      $("dxError").textContent = apiErrorMessage(error, t("erp.bk.v.failed"));
      $("dxError").hidden = false;
    } finally {
      $("dxSave").disabled = false;
    }
  });

  // --- the page -------------------------------------------------------------------------------------------
  erpBooks.modal($("dvModal"), closeForm);
  erpBooks.modal($("dxModal"), closeExpense);
  const openRow = (row) => erpBooks.openVoucher(row.dataset.open, { changed: () => load() });
  $("dvTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openRow(row);
  });
  $("dvTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openRow(row);
  });
  $("dvQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  for (const id of ["dvType", "dvFrom", "dvTo", "dvCancelled"]) $(id).addEventListener("change", () => load());
  $("dvMore").addEventListener("click", () => load({ more: true }));
  $("dvAdd").addEventListener("click", () => openForm(state.type));
  $("dvExpense").addEventListener("click", openExpense);
  $("dvAdd").hidden = !may("create");
  $("dvExpense").hidden = !may("create");

  crmI18n.ready.then(async () => {
    $("dvFrom").value = erpBooks.monthStart();
    $("dvTo").value = erpBooks.today();
    if (params.get("type")) $("dvType").value = params.get("type");
    await load();
    if (params.get("id")) erpBooks.openVoucher(params.get("id"), { changed: () => load() });
    else if (may("create") && params.get("new") === "expense") openExpense();
    else if (may("create") && params.get("new")) openForm(params.get("new"));
  });
})();
