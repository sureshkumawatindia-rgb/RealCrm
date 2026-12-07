/**
 * erp-ledgers.js — agreem360 ERP → Accounts → Ledgers (D160; docs/ERP.md section 7): the chart of
 * accounts in Tally's groups with each ledger's balance today; add or change a ledger (its group,
 * opening balance, GSTIN, a bank's details), archive one no longer used. A ledger's window is its
 * statement for a period with the running balance — the cash book and the bank book are those of
 * the cash and bank ledgers; each line opens its voucher.
 * GET/POST /erp/books/ledgers, PATCH /erp/books/ledgers/:id, GET /erp/books/ledgers/:id/statement.
 */
(function erpLedgers() {
  const $ = (id) => document.getElementById(id);
  const { money, may, params } = erpBooks;
  const NATURES = ["liability", "asset", "income", "expense"];
  const state = { groups: [], ledgers: [], timer: null, editing: null, open: null, statement: null };

  // A group's top group (a sub-group's parent).
  const topOf = (key) => {
    let group = state.groups.find((g) => g.key === key);
    while (group?.parent) group = state.groups.find((g) => g.key === group.parent);
    return group || null;
  };
  const order = (key) => state.groups.findIndex((g) => g.key === key);
  const isBankGroup = (key) => ["bank_accounts", "bank_od"].includes(key);

  // --- the chart of accounts --------------------------------------------------------------------------
  function groupFilterOptions() {
    const keep = $("lgGroup").value;
    $("lgGroup").innerHTML = `<option value="">${escapeHtml(t("erp.bk.lg.allGroups"))}</option>${state.groups.map((g) => erpBuy.opt(g.key, `${g.parent ? "— " : ""}${erpBooks.groupName(g.key)}`, g.key === keep)).join("")}`;
  }

  function renderList() {
    if (!state.ledgers.length) {
      $("lgTable").innerHTML = erpBooks.emptyHtml(t($("lgQ").value.trim() || $("lgGroup").value || $("lgShow").value !== "true" ? "erp.bk.lg.noneFound" : "erp.bk.lg.empty"));
      return;
    }
    const sorted = [...state.ledgers].sort((a, b) => order(topOf(a.group)?.key) - order(topOf(b.group)?.key) || order(a.group) - order(b.group) || a.name.localeCompare(b.name));
    let top = null;
    const rows = [];
    for (const l of sorted) {
      const primary = topOf(l.group)?.key || l.group;
      if (primary !== top) {
        top = primary;
        rows.push(`<tr class="bk-head-row"><td colspan="3">${escapeHtml(erpBooks.groupName(primary))}</td></tr>`);
      }
      rows.push(`<tr data-open="${escapeHtml(l.id)}" tabindex="0"${l.active ? "" : ' class="is-undone"'}>
        <td><b>${escapeHtml(l.name)}</b>${l.gstin ? `<small class="erp-sub" translate="no">${escapeHtml(l.gstin)}</small>` : ""}${l.active ? "" : `<small class="erp-sub">${escapeHtml(t("erp.bk.lg.archivedOne"))}</small>`}</td>
        <td>${escapeHtml(erpBooks.groupName(l.group))}${l.party ? `<small class="erp-sub">${escapeHtml(t(l.party.kind === "supplier" ? "erp.bk.lg.supplier" : "erp.bk.lg.customer"))}</small>` : ""}</td>
        <td class="num">${escapeHtml(erpBooks.balance(l.balancePaise || 0))}</td>
      </tr>`);
    }
    $("lgTable").innerHTML = `<table>
      <thead><tr><th>${escapeHtml(t("erp.bk.col.ledger"))}</th><th>${escapeHtml(t("erp.bk.col.group"))}</th><th class="num">${escapeHtml(t("erp.bk.col.balance"))}</th></tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>`;
  }

  async function load() {
    const query = new URLSearchParams({ active: $("lgShow").value });
    if ($("lgGroup").value) query.set("group", $("lgGroup").value);
    if ($("lgQ").value.trim()) query.set("q", $("lgQ").value.trim());
    try {
      const data = await crmApi(`/erp/books/ledgers?${query}`);
      if (!state.groups.length) {
        state.groups = data.groups;
        groupFilterOptions();
      }
      state.ledgers = data.ledgers;
      renderList();
    } catch (error) {
      $("lgTable").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
      for (const id of ["lgAdd", "lgCash", "lgBank"]) $(id).hidden = true;
    }
  }

  // --- a ledger's statement ---------------------------------------------------------------------------
  function statementHtml(s) {
    const rows = s.rows.map((r) => `<tr data-voucher="${escapeHtml(r.voucherId)}" tabindex="0">
      <td>${escapeHtml(erpFmt.day(r.date))}</td>
      <td>${escapeHtml(r.particulars || "—")}${r.narration ? `<small class="erp-sub">${escapeHtml(r.narration)}</small>` : ""}</td>
      <td><span translate="no">${escapeHtml(r.number)}</span><small class="erp-sub">${escapeHtml(erpBooks.typeName(r.type))}</small></td>
      <td class="num">${escapeHtml(erpBooks.amount(r.debitPaise))}</td>
      <td class="num">${escapeHtml(erpBooks.amount(r.creditPaise))}</td>
      <td class="num">${escapeHtml(erpBooks.balance(r.balancePaise))}</td>
    </tr>`).join("");
    return `<div class="report-table erp-click-table bk-statement"><table>
      <thead><tr><th>${escapeHtml(t("erp.dn.date"))}</th><th>${escapeHtml(t("erp.bk.col.particulars"))}</th><th>${escapeHtml(t("erp.bk.col.voucher"))}</th><th class="num">${escapeHtml(t("erp.bk.col.debit"))}</th><th class="num">${escapeHtml(t("erp.bk.col.credit"))}</th><th class="num">${escapeHtml(t("erp.bk.col.balance"))}</th></tr></thead>
      <tbody>
        <tr class="bk-total"><td colspan="5">${escapeHtml(t("erp.bk.lg.openingRow"))}</td><td class="num">${escapeHtml(erpBooks.balance(s.openingPaise))}</td></tr>
        ${rows || `<tr><td colspan="6" class="erp-empty">${escapeHtml(t("erp.bk.lg.noLines"))}</td></tr>`}
      </tbody>
      <tfoot><tr class="bk-total"><td colspan="3">${escapeHtml(t("erp.bk.lg.closingRow"))}</td><td class="num">${escapeHtml(money(s.debitPaise))}</td><td class="num">${escapeHtml(money(s.creditPaise))}</td><td class="num">${escapeHtml(erpBooks.balance(s.closingPaise))}</td></tr></tfoot>
    </table></div>`;
  }

  function windowActions(l) {
    const fixedGroup = Boolean(l.systemKey);
    return [
      may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-edit><i class="fa-solid fa-pen"></i> ${escapeHtml(t("common.edit"))}</button>` : "",
      may("edit") && !fixedGroup ? `<button class="btn btn-outline btn-sm" type="button" data-archive>${escapeHtml(t(l.active ? "erp.bk.lg.archive" : "erp.bk.lg.restore"))}</button>` : "",
      `<button class="btn btn-outline btn-sm" type="button" data-csv><i class="fa-solid fa-file-csv"></i> ${escapeHtml(t("erp.moves.csv"))}</button>`,
      erpBooks.isBank(l) ? `<a class="btn btn-outline btn-sm" href="erp-bank.html?ledger=${encodeURIComponent(l.id)}"><i class="fa-solid fa-building-columns"></i> ${escapeHtml(t("nav.erpBank"))}</a>` : "",
    ].join("");
  }

  async function loadStatement() {
    const l = state.open;
    if (!l) return;
    const query = new URLSearchParams();
    if ($("lgFrom").value) query.set("from", $("lgFrom").value);
    if ($("lgTo").value) query.set("to", $("lgTo").value);
    $("lgWinBody").innerHTML = erpBooks.loadingHtml();
    try {
      const s = await crmApi(`/erp/books/ledgers/${encodeURIComponent(l.id)}/statement?${query}`);
      state.statement = s;
      state.open = s.ledger;
      $("lgWinFacts").innerHTML = [
        escapeHtml(erpBooks.groupName(s.ledger.group)),
        `<b>${escapeHtml(t("erp.bk.lg.closing", { balance: erpBooks.balance(s.closingPaise) }))}</b>`,
        s.ledger.gstin ? `<span translate="no">${escapeHtml(s.ledger.gstin)}</span>` : "",
        s.ledger.active ? "" : `<span class="badge badge-neutral">${escapeHtml(t("erp.bk.lg.archivedOne"))}</span>`,
      ].filter(Boolean).join(" · ");
      $("lgWinActions").innerHTML = windowActions(s.ledger);
      $("lgWinBody").innerHTML = statementHtml(s);
    } catch (error) {
      $("lgWinBody").innerHTML = erpBooks.emptyHtml(apiErrorMessage(error, t("erp.bk.loadFailed")));
    }
  }

  async function openWindow(ledger) {
    state.open = ledger;
    $("lgWinTitle").textContent = ledger.name;
    $("lgWinFacts").textContent = erpBooks.groupName(ledger.group);
    $("lgWinActions").innerHTML = "";
    if (!$("lgFrom").value) $("lgFrom").value = erpBooks.yearStart();
    if (!$("lgTo").value) $("lgTo").value = erpBooks.today();
    $("lgWin").classList.add("open");
    await loadStatement();
  }
  async function openById(id) {
    const found = state.ledgers.find((l) => String(l.id) === String(id)) || (await erpBooks.ledgers(true).catch(() => ({ ledgers: [] }))).ledgers.find((l) => String(l.id) === String(id));
    if (found) await openWindow(found);
  }
  const closeWindow = () => {
    $("lgWin").classList.remove("open");
    state.open = null;
  };

  function statementCsv() {
    const s = state.statement;
    if (!s) return;
    const rows = [
      [t("erp.dn.date"), t("erp.bk.col.type"), t("erp.bk.col.number"), t("erp.bk.col.particulars"), t("erp.bk.f.narration"), t("erp.bk.col.debit"), t("erp.bk.col.credit"), t("erp.bk.col.balance")],
      ["", "", "", t("erp.bk.lg.openingRow"), "", "", "", erpBooks.balance(s.openingPaise)],
      ...s.rows.map((r) => [r.date.slice(0, 10), erpBooks.typeName(r.type), r.number, r.particulars, r.narration, erpBooks.rs(r.debitPaise), erpBooks.rs(r.creditPaise), erpBooks.balance(r.balancePaise)]),
      ["", "", "", t("erp.bk.lg.closingRow"), "", erpBooks.rs(s.debitPaise), erpBooks.rs(s.creditPaise), erpBooks.balance(s.closingPaise)],
    ];
    erpBooks.downloadCsv(rows, `ledger-${s.ledger.name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}-${$("lgTo").value || erpBooks.today()}.csv`);
  }

  async function archive() {
    const l = state.open;
    if (!l) return;
    if (l.active && !window.confirm(t("erp.bk.lg.archiveAsk", { name: l.name }))) return;
    try {
      await crmApi(`/erp/books/ledgers/${encodeURIComponent(l.id)}`, jsonRequest("PATCH", { active: !l.active }));
      showToast(t(l.active ? "erp.bk.lg.archivedDone" : "erp.bk.lg.restoredDone", { name: l.name }), "success");
      erpBooks.forget();
      await load();
      await loadStatement();
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.bk.lg.failed")), "error");
    }
  }

  // --- add or change a ledger -------------------------------------------------------------------------------
  function groupOptions(selected) {
    return NATURES.map((nature) => `<optgroup label="${escapeHtml(t(`erp.bk.nature.${nature}`))}">${state.groups.filter((g) => g.nature === nature)
      .map((g) => erpBuy.opt(g.key, `${g.parent ? "— " : ""}${erpBooks.groupName(g.key)}`, g.key === selected)).join("")}</optgroup>`).join("");
  }
  function layoutForm() {
    const group = $("lgGroupPick").value;
    $("lgBankBox").hidden = !isBankGroup(group);
    const l = state.editing;
    $("lgGroupHint").textContent = l && (l.systemKey || l.party) ? t("erp.bk.lg.groupFixed") : t(`erp.bk.lg.natureHint.${state.groups.find((g) => g.key === group)?.nature || "asset"}`);
  }

  async function openForm(ledger = null) {
    if (!state.groups.length) await load();
    if (!state.groups.length) return;
    state.editing = ledger;
    $("lgFormTitle").textContent = ledger ? t("erp.bk.lg.editTitle", { name: ledger.name }) : t("erp.bk.lg.add");
    $("lgName").value = ledger?.name || "";
    $("lgGroupPick").innerHTML = groupOptions(ledger?.group || "indirect_expenses");
    $("lgGroupPick").disabled = Boolean(ledger && (ledger.systemKey || ledger.party));
    const opening = ledger?.openingPaise || 0;
    $("lgOpening").value = opening ? erpBuy.inputRupees(Math.abs(opening)) : "";
    $("lgOpeningSide").value = opening < 0 ? "cr" : "dr";
    const supplier = ledger?.party?.kind === "supplier";
    $("lgOpening").disabled = supplier;
    $("lgOpeningSide").disabled = supplier;
    $("lgOpeningHint").textContent = supplier ? t("erp.bk.lg.openingSupplier") : t("erp.bk.lg.openingHint");
    $("lgGstin").value = ledger?.gstin || "";
    $("lgBankName").value = ledger?.bank?.bankName || "";
    $("lgAccount").value = ledger?.bank?.accountNumber || "";
    $("lgIfsc").value = ledger?.bank?.ifsc || "";
    $("lgNotes").value = ledger?.notes || "";
    $("lgError").hidden = true;
    layoutForm();
    $("lgModal").classList.add("open");
    $("lgName").focus();
  }
  const closeForm = () => $("lgModal").classList.remove("open");
  $("lgGroupPick").addEventListener("change", layoutForm);

  $("lgForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("lgName").value.trim();
    if (!name) {
      $("lgError").textContent = t("erp.bk.lg.nameNeeded");
      $("lgError").hidden = false;
      return;
    }
    const l = state.editing;
    const amount = erpBuy.toPaise($("lgOpening").value) || 0;
    const body = { name, gstin: $("lgGstin").value.trim().toUpperCase(), notes: $("lgNotes").value.trim() };
    if (!$("lgGroupPick").disabled) body.group = $("lgGroupPick").value;
    if (!$("lgOpening").disabled) body.openingPaise = $("lgOpeningSide").value === "cr" ? -Math.abs(amount) : Math.abs(amount);
    if (isBankGroup($("lgGroupPick").value)) body.bank = { bankName: $("lgBankName").value.trim(), accountNumber: $("lgAccount").value.trim(), ifsc: $("lgIfsc").value.trim().toUpperCase() };
    $("lgSave").disabled = true;
    try {
      const saved = l
        ? await crmApi(`/erp/books/ledgers/${encodeURIComponent(l.id)}`, jsonRequest("PATCH", body))
        : await crmApi("/erp/books/ledgers", jsonRequest("POST", body));
      closeForm();
      showToast(t(l ? "erp.bk.lg.saved" : "erp.bk.lg.added", { name: saved.name }), "success");
      erpBooks.forget();
      await load();
      if (state.open && l && String(state.open.id) === String(saved.id)) {
        $("lgWinTitle").textContent = saved.name;
        await loadStatement();
      }
    } catch (error) {
      $("lgError").textContent = apiErrorMessage(error, t("erp.bk.lg.failed"));
      $("lgError").hidden = false;
    } finally {
      $("lgSave").disabled = false;
    }
  });

  // --- the page ---------------------------------------------------------------------------------------------
  erpBooks.modal($("lgModal"), closeForm);
  erpBooks.modal($("lgWin"), closeWindow);
  const openRow = (row) => openById(row.dataset.open);
  $("lgTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openRow(row);
  });
  $("lgTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openRow(row);
  });
  $("lgWin").addEventListener("click", (event) => {
    const line = event.target.closest("[data-voucher]");
    if (line) erpBooks.openVoucher(line.dataset.voucher, { changed: async () => { await load(); await loadStatement(); } });
    else if (event.target.closest("[data-edit]") && state.open) openForm(state.open);
    else if (event.target.closest("[data-archive]")) archive();
    else if (event.target.closest("[data-csv]")) statementCsv();
  });
  $("lgWin").addEventListener("keydown", (event) => {
    const line = event.target.closest("[data-voucher]");
    if (line && event.key === "Enter") erpBooks.openVoucher(line.dataset.voucher);
  });
  for (const id of ["lgFrom", "lgTo"]) $(id).addEventListener("change", loadStatement);
  $("lgQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(load, 300);
  });
  for (const id of ["lgGroup", "lgShow"]) $(id).addEventListener("change", load);
  $("lgAdd").addEventListener("click", () => openForm());
  $("lgAdd").hidden = !may("edit");
  const openBook = async (key) => {
    const { ledgers } = await erpBooks.ledgers(true).catch(() => ({ ledgers: [] }));
    const ledger = ledgers.find((l) => l.systemKey === key);
    if (ledger) await openWindow(ledger);
  };
  $("lgCash").addEventListener("click", () => openBook("cash"));
  $("lgBank").addEventListener("click", () => openBook("bank"));

  crmI18n.ready.then(async () => {
    await load();
    if (params.get("ledger")) await openById(params.get("ledger"));
    else if (params.get("book")) await openBook(params.get("book"));
    else if (params.get("new") && may("edit")) openForm();
  });
})();
