/**
 * erp-bank.js — agreem360 ERP → Accounts → Bank reconciliation (D160; docs/ERP.md section 7): the
 * bank's statement, read here from its CSV (the columns found by their names, or chosen), comes in
 * line by line and is matched with the books — the same amount on the same side, up to a week apart.
 * A line's window: match it by hand, make a voucher of what only the bank knew (charges, interest),
 * or leave it out. The reconciliation: the balance as per the books, what has not reached the bank
 * yet, and the balance the bank should show.
 * GET /erp/books/bank, /erp/books/bank/:id; POST /erp/books/bank/:id/statement,
 * /erp/books/bank/lines/:id/match|unmatch|ignore|voucher.
 */
(function erpBank() {
  const $ = (id) => document.getElementById(id);
  const { money, may, params } = erpBooks;
  const CHUNK = 5000;
  const state = { ledgers: [], data: null, file: null, open: null };
  const e = (text) => escapeHtml(String(text ?? ""));
  // valueHtml is already escaped: a balance keeps its Dr/Cr small, so the figure stays on one line.
  const kpi = (label, valueHtml, sub = "", cls = "") => `<div class="stat-card ${cls}"><div class="label">${e(label)}</div><div class="value">${valueHtml}</div>${sub ? `<div class="report-note">${e(sub)}</div>` : ""}</div>`;
  const STATUS = { open: "badge-warning", matched: "badge-success", ignored: "badge-neutral" };
  const statusBadge = (s) => `<span class="badge ${STATUS[s] || "badge-neutral"}">${e(t(`erp.bk.br.status.${s}`))}</span>`;
  const inOut = (paise) => (paise > 0 ? t("erp.bk.br.in", { amount: money(paise) }) : t("erp.bk.br.out", { amount: money(-paise) }));

  // --- the statement file ---------------------------------------------------------------------------------
  // CSV rows (quotes, commas, new lines inside quotes); a ; or tab separated file too.
  function parseCsv(text) {
    const first = text.split(/\r?\n/, 1)[0] || "";
    const sep = [",", ";", "\t"].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === sep) {
        row.push(field.trim());
        field = "";
      } else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i += 1;
        row.push(field.trim());
        if (row.some((cell) => cell !== "")) rows.push(row);
        row = [];
        field = "";
      } else field += c;
    }
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
    return rows;
  }

  // The columns by their names (as Indian banks name them).
  const FIND = {
    date: [/^(txn|tran|transaction|posting)?[\s.]*date$/i, /date/i],
    desc: [/narration|description|particulars|details|remarks/i],
    ref: [/ref|cheque|chq|utr|instrument/i],
    out: [/withdrawal|debit|^dr\.?$|paid out|money out/i],
    in: [/deposit|credit|^cr\.?$|paid in|money in/i],
    amount: [/^(txn|transaction)?\s*amount/i],
    bal: [/balance/i],
  };
  const columnOf = (heads, key, taken = []) => {
    for (const pattern of FIND[key]) {
      const index = heads.findIndex((h, i) => pattern.test(h) && !taken.includes(i) && !(key !== "bal" && /balance/i.test(h)));
      if (index >= 0) return index;
    }
    return -1;
  };
  // The header: the row (of the first 40) that names the most known columns.
  function headerOf(rows) {
    let best = { index: -1, score: 0 };
    rows.slice(0, 40).forEach((row, index) => {
      const score = ["date", "desc", "ref", "out", "in", "amount", "bal"].filter((key) => columnOf(row, key) >= 0).length;
      if (score > best.score) best = { index, score };
    });
    return best.score >= 2 ? best.index : -1;
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  // A statement's date as YYYY-MM-DD (31/03/2026, 31-03-26, 31-Mar-2026, 31 Mar 2026, 2026-03-31).
  function dayOf(text, order = "dmy") {
    const s = String(text || "").trim();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    let y;
    let mo;
    let d;
    if (m) [, y, mo, d] = m.map(Number);
    else if ((m = s.match(/^(\d{1,2})[-/.\s]+([A-Za-z]{3,9})[-/.,\s]+(\d{2,4})/))) {
      d = Number(m[1]);
      mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
      y = Number(m[3]);
    } else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      [d, mo] = order === "mdy" ? [b, a] : [a, b];
      y = Number(m[3]);
    } else return null;
    if (y < 100) y += 2000;
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y > 1990 && y < 2100)) return null;
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCDate() !== d) return null;
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  // An amount in a statement: 1,25,000.50 · (500.00) · 500.00 Dr · -500 → paise (Dr / brackets / minus: negative).
  function paiseOf(text) {
    let s = String(text || "").trim();
    if (!s || s === "-") return 0;
    let sign = 1;
    if (/\bdr\.?$/i.test(s)) sign = -1;
    s = s.replace(/\b(cr|dr)\.?$/i, "").trim();
    if (/^\(.*\)$/.test(s)) {
      sign = -sign;
      s = s.slice(1, -1);
    }
    s = s.replace(/[₹,\s]|inr|rs\.?/gi, "");
    if (s.startsWith("-")) {
      sign = -sign;
      s = s.slice(1);
    }
    const n = Number(s);
    return Number.isFinite(n) ? sign * Math.round(n * 100) : null;
  }

  function columnOptions(heads, selected, blank) {
    return `${blank ? `<option value="-1">${e(blank)}</option>` : ""}${heads.map((h, i) => erpBuy.opt(String(i), h || t("erp.bk.br.column", { n: i + 1 }), i === selected)).join("")}`;
  }

  // The statement's lines as the columns say.
  function linesOf() {
    const f = state.file;
    if (!f) return { rows: [], left: 0 };
    const col = (id) => Number($(id).value);
    const [cDate, cDesc, cRef, cOut, cIn, cBal] = ["brColDate", "brColDesc", "brColRef", "brColOut", "brColIn", "brColBal"].map(col);
    const order = $("brDates").value;
    const rows = [];
    let left = 0;
    for (const r of f.rows.slice(f.header + 1)) {
      const date = dayOf(r[cDate], order);
      let amount;
      if (cIn >= 0 && cIn === cOut) amount = paiseOf(r[cIn]);
      else amount = (cIn >= 0 ? Math.abs(paiseOf(r[cIn]) || 0) : 0) - (cOut >= 0 ? Math.abs(paiseOf(r[cOut]) || 0) : 0);
      if (!date || !amount) {
        left += 1;
        continue;
      }
      const balance = cBal >= 0 ? paiseOf(r[cBal]) : null;
      rows.push({
        date, description: cDesc >= 0 ? (r[cDesc] || "").slice(0, 300) : "", reference: cRef >= 0 ? (r[cRef] || "").slice(0, 80) : "",
        amountPaise: amount, ...(Number.isFinite(balance) && cBal >= 0 && r[cBal] !== "" && { balancePaise: balance }),
      });
    }
    return { rows, left };
  }

  function preview() {
    const { rows, left } = linesOf();
    $("brPreviewNote").textContent = rows.length ? t("erp.bk.br.previewNote", { n: rows.length, left }) : t("erp.bk.br.previewNone");
    $("brPreview").innerHTML = rows.length ? `<table>
      <thead><tr><th>${e(t("erp.dn.date"))}</th><th>${e(t("erp.bk.br.colDesc"))}</th><th class="num">${e(t("erp.bk.br.moneyOut"))}</th><th class="num">${e(t("erp.bk.br.moneyIn"))}</th><th class="num">${e(t("erp.bk.br.colBal"))}</th></tr></thead>
      <tbody>${rows.slice(0, 5).map((r) => `<tr><td>${e(erpFmt.day(`${r.date}T12:00:00+05:30`))}</td><td>${e(r.description)}${r.reference ? `<small class="erp-sub">${e(r.reference)}</small>` : ""}</td><td class="num">${r.amountPaise < 0 ? e(money(-r.amountPaise)) : ""}</td><td class="num">${r.amountPaise > 0 ? e(money(r.amountPaise)) : ""}</td><td class="num">${r.balancePaise != null ? e(money(r.balancePaise)) : ""}</td></tr>`).join("")}</tbody>
    </table>` : "";
  }

  async function readFile(file) {
    $("brError").hidden = true;
    $("brMap").hidden = true;
    state.file = null;
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      $("brError").textContent = t("erp.bk.br.tooBig");
      $("brError").hidden = false;
      return;
    }
    const text = (await file.text()).replace(/^﻿/, "");
    const rows = parseCsv(text);
    const header = headerOf(rows);
    if (header < 0) {
      $("brError").textContent = t("erp.bk.br.noHeader");
      $("brError").hidden = false;
      return;
    }
    const heads = rows[header];
    state.file = { rows, header, heads };
    const date = columnOf(heads, "date");
    const amount = columnOf(heads, "amount", [date]);
    let out = columnOf(heads, "out", [date]);
    let into = columnOf(heads, "in", [date, out]);
    if ((out < 0 || into < 0) && amount >= 0) {
      out = amount;
      into = amount;
    }
    const none = t("erp.bk.br.noColumn");
    $("brColDate").innerHTML = columnOptions(heads, date, "");
    $("brColDesc").innerHTML = columnOptions(heads, columnOf(heads, "desc"), none);
    $("brColRef").innerHTML = columnOptions(heads, columnOf(heads, "ref", [date]), none);
    $("brColOut").innerHTML = columnOptions(heads, out, none);
    $("brColIn").innerHTML = columnOptions(heads, into, none);
    $("brColBal").innerHTML = columnOptions(heads, columnOf(heads, "bal"), none);
    // Day first, unless a date in the file says otherwise (a "day" above 12 in the second place).
    const sample = rows.slice(header + 1, header + 60).map((r) => String(r[date] || "").match(/^(\d{1,2})[-/.](\d{1,2})[-/.]/)).filter(Boolean);
    $("brDates").value = sample.some((m) => Number(m[2]) > 12) && !sample.some((m) => Number(m[1]) > 12) ? "mdy" : "dmy";
    $("brMap").hidden = false;
    preview();
  }

  function openImport() {
    if (!state.data) return;
    $("brFile").value = "";
    $("brMap").hidden = true;
    $("brError").hidden = true;
    state.file = null;
    $("brModal").classList.add("open");
    $("brFile").focus();
  }
  const closeImport = () => $("brModal").classList.remove("open");

  $("brForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const { rows } = linesOf();
    if (!rows.length) {
      $("brError").textContent = t(state.file ? "erp.bk.br.previewNone" : "erp.bk.br.fileNeeded");
      $("brError").hidden = false;
      return;
    }
    $("brSave").disabled = true;
    const total = { added: 0, skipped: 0, matched: 0 };
    try {
      for (let i = 0; i < rows.length; i += CHUNK) {
        const done = await crmApi(`/erp/books/bank/${encodeURIComponent($("brLedger").value)}/statement`, jsonRequest("POST", { rows: rows.slice(i, i + CHUNK) }));
        for (const key of Object.keys(total)) total[key] += done[key];
      }
      closeImport();
      showToast(t("erp.bk.br.imported", total), "success");
      await load();
    } catch (error) {
      $("brError").textContent = apiErrorMessage(error, t("erp.bk.br.failed"));
      $("brError").hidden = false;
    } finally {
      $("brSave").disabled = false;
    }
  });
  $("brFile").addEventListener("change", () => readFile($("brFile").files[0]));
  for (const id of ["brColDate", "brColDesc", "brColRef", "brColOut", "brColIn", "brColBal", "brDates"]) $(id).addEventListener("change", preview);

  // --- the reconciliation ------------------------------------------------------------------------------------
  const sideHtml = (paise) => {
    const side = erpBooks.sideOf(paise || 0);
    return side ? `${e(money(Math.abs(paise)))} <small class="bk-side-tag">${e(side)}</small>` : e(money(0));
  };
  // The statement's last balance against the balance the bank should show, as a line under the four figures.
  function statementHtml(s) {
    if (s.statementBalancePaise == null) return "";
    const diff = s.statementBalancePaise - s.bankBalancePaise;
    return `<p class="report-note bk-agree${diff ? " is-warn" : ""}" role="status"><b>${e(t("erp.bk.br.statementBalance"))}: ${e(money(s.statementBalancePaise))}</b> · ${e(diff ? t("erp.bk.br.differs", { amount: money(Math.abs(diff)) }) : t("erp.bk.br.agrees"))}</p>`;
  }

  function summaryHtml(s) {
    return `<div class="stat-grid erp-kpis">
      ${kpi(t("erp.bk.br.asBooks"), sideHtml(s.bookBalancePaise))}
      ${kpi(t("erp.bk.br.notCleared"), e(money(s.notClearedPaise)), t("erp.bk.br.notClearedSub"))}
      ${kpi(t("erp.bk.br.notPresented"), e(money(s.notPresentedPaise)), t("erp.bk.br.notPresentedSub"))}
      ${kpi(t("erp.bk.br.asBank"), sideHtml(s.bankBalancePaise), t("erp.bk.br.asBankSub"), "success")}
    </div>
    ${statementHtml(s)}
    ${s.openLines ? `<p class="report-note">${e(t(s.openLines === 1 ? "erp.bk.br.openLines.one" : "erp.bk.br.openLines.many", { n: s.openLines }))}</p>` : ""}`;
  }

  function renderLines() {
    const d = state.data;
    const show = $("brShow").value;
    const lines = d.statement.filter((l) => !show || l.status === show);
    $("brLines").innerHTML = lines.length ? `<table>
      <thead><tr><th>${e(t("erp.dn.date"))}</th><th>${e(t("erp.bk.br.colDesc"))}</th><th class="num">${e(t("erp.bk.br.moneyOut"))}</th><th class="num">${e(t("erp.bk.br.moneyIn"))}</th><th>${e(t("erp.bk.br.matchedWith"))}</th></tr></thead>
      <tbody>${lines.map((l) => `<tr data-line="${e(l.id)}" tabindex="0">
        <td>${e(erpFmt.day(l.date))}</td>
        <td>${e(l.description || "—")}${l.reference ? `<small class="erp-sub">${e(l.reference)}</small>` : ""}</td>
        <td class="num">${l.amountPaise < 0 ? e(money(-l.amountPaise)) : ""}</td>
        <td class="num">${l.amountPaise > 0 ? e(money(l.amountPaise)) : ""}</td>
        <td>${l.voucher ? `<b translate="no">${e(l.voucher.number)}</b> <small>${e(erpBooks.typeName(l.voucher.type))}</small>` : statusBadge(l.status)}</td>
      </tr>`).join("")}</tbody>
    </table>` : erpBooks.emptyHtml(t(d.statement.length ? "erp.bk.br.noneShown" : "erp.bk.br.noStatement"));
    $("brBook").innerHTML = d.bookOpen.length ? `<table>
      <thead><tr><th>${e(t("erp.dn.date"))}</th><th>${e(t("erp.bk.col.voucher"))}</th><th>${e(t("erp.bk.f.narration"))}</th><th class="num">${e(t("erp.bk.br.moneyOut"))}</th><th class="num">${e(t("erp.bk.br.moneyIn"))}</th></tr></thead>
      <tbody>${d.bookOpen.map((b) => `<tr data-voucher="${e(b.voucherId)}" tabindex="0">
        <td>${e(erpFmt.day(b.date))}</td>
        <td><b translate="no">${e(b.number)}</b><small class="erp-sub">${e(erpBooks.typeName(b.type))}</small></td>
        <td>${e(b.narration || "—")}${b.reference ? `<small class="erp-sub">${e(b.reference)}</small>` : ""}</td>
        <td class="num">${b.amountPaise < 0 ? e(money(-b.amountPaise)) : ""}</td>
        <td class="num">${b.amountPaise > 0 ? e(money(b.amountPaise)) : ""}</td>
      </tr>`).join("")}</tbody>
    </table>` : erpBooks.emptyHtml(t("erp.bk.br.bookAllIn"));
  }

  async function load() {
    const id = $("brLedger").value;
    if (!id) return;
    try {
      const query = new URLSearchParams({ to: $("brTo").value || erpBooks.today() });
      state.data = await crmApi(`/erp/books/bank/${encodeURIComponent(id)}?${query}`);
      $("brSummary").innerHTML = summaryHtml(state.data.summary);
      renderLines();
    } catch (error) {
      $("brLines").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
    }
  }

  // --- a statement line's window ------------------------------------------------------------------------------
  function lineWindowHtml(l) {
    const d = state.data;
    if (l.status === "matched") {
      return `<p>${e(t("erp.bk.br.matchedNote", { number: l.voucher?.number || "—" }))}</p>
        <div class="erp-item-actions">
          ${l.voucher ? `<button class="btn btn-outline btn-sm" type="button" data-open-voucher="${e(l.voucher.id)}">${e(t("erp.bk.br.openVoucher"))}</button>` : ""}
          ${may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-unmatch>${e(t("erp.bk.br.unmatch"))}</button>` : ""}
        </div>`;
    }
    if (l.status === "ignored") {
      return `<p>${e(t("erp.bk.br.ignoredNote"))}</p>
        ${may("edit") ? `<div class="erp-item-actions"><button class="btn btn-outline btn-sm" type="button" data-unmatch>${e(t("erp.bk.br.bringBack"))}</button></div>` : ""}`;
    }
    const day = (date) => Math.round(new Date(date).getTime() / 86400000);
    const same = d.bookOpen.filter((b) => b.amountPaise === l.amountPaise).sort((a, b) => Math.abs(day(a.date) - day(l.date)) - Math.abs(day(b.date) - day(l.date)));
    const into = l.amountPaise > 0;
    return `
      <h4 class="erp-item-h">${e(t("erp.bk.br.candidates"))}</h4>
      ${same.length ? `<ul class="erp-list buy-list">${same.map((b) => `<li>
        <span><b translate="no">${e(b.number)}</b> <small>${e([erpFmt.day(b.date), erpBooks.typeName(b.type), b.narration].filter(Boolean).join(" · "))}</small></span>
        <span class="erp-list__right">${e(money(Math.abs(b.amountPaise)))} ${may("edit") ? `<button class="btn btn-primary btn-sm" type="button" data-match="${e(b.voucherLineId)}">${e(t("erp.bk.br.match"))}</button>` : ""}</span>
      </li>`).join("")}</ul>` : `<p class="bk-hint">${e(t("erp.bk.br.noCandidates"))}</p>`}
      ${may("create") ? `<h4 class="erp-item-h">${e(t("erp.bk.br.makeTitle"))}</h4>
      <p class="bk-hint">${e(t(into ? "erp.bk.br.makeHintIn" : "erp.bk.br.makeHintOut"))}</p>
      <form id="brVoucherForm" novalidate>
        <div class="field-row">
          <div class="field"><label for="brVoucherLedger">${e(t(into ? "erp.bk.br.fromLedger" : "erp.bk.br.forLedger"))}</label><select id="brVoucherLedger"></select></div>
          <div class="field"><label for="brVoucherNarration">${e(t("erp.bk.f.narration"))}</label><input id="brVoucherNarration" type="text" maxlength="300" value="${e(l.description)}" /></div>
        </div>
        <div class="data-actions"><button class="btn btn-primary btn-sm" type="submit">${e(t(into ? "erp.bk.br.makeReceipt" : "erp.bk.br.makePayment"))}</button></div>
      </form>` : ""}
      ${may("edit") ? `<div class="erp-item-actions bk-ignore"><button class="btn btn-outline btn-sm" type="button" data-ignore>${e(t("erp.bk.br.ignore"))}</button> <small class="settings-hint">${e(t("erp.bk.br.ignoreHint"))}</small></div>` : ""}`;
  }

  async function openLine(id) {
    const l = state.data?.statement.find((x) => String(x.id) === String(id));
    if (!l) return;
    state.open = l;
    $("brWinTitle").textContent = l.description || erpFmt.day(l.date);
    $("brWinFacts").innerHTML = [e(erpFmt.day(l.date)), `<b>${e(inOut(l.amountPaise))}</b>`, l.reference ? e(l.reference) : "", statusBadge(l.status)].filter(Boolean).join(" · ");
    $("brWinBody").innerHTML = lineWindowHtml(l);
    const select = $("brVoucherLedger");
    if (select) {
      const into = l.amountPaise > 0;
      const { ledgers } = await erpBooks.ledgers();
      const usual = ledgers.find((x) => x.name === (into ? "Interest Received" : "Bank Charges")); // i18n-ok: starter ledgers' names (data, accountGroups.js)
      select.innerHTML = await erpBooks.ledgerOptions({ only: (x) => String(x.id) !== String(state.data.ledger.id), selected: usual?.id || "" });
    }
    $("brWin").classList.add("open");
  }
  const closeLine = () => {
    $("brWin").classList.remove("open");
    state.open = null;
  };

  async function act(path, body, done) {
    try {
      await crmApi(`/erp/books/bank/lines/${encodeURIComponent(state.open.id)}/${path}`, jsonRequest("POST", body));
      showToast(t(done), "success");
      const id = state.open.id;
      await load();
      await openLine(id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.bk.br.failed")), "error");
    }
  }

  $("brWinBody").addEventListener("click", (event) => {
    const match = event.target.closest("[data-match]");
    if (match) act("match", { voucherLineId: match.dataset.match }, "erp.bk.br.matchedDone");
    else if (event.target.closest("[data-unmatch]")) act("unmatch", {}, "erp.bk.br.unmatchedDone");
    else if (event.target.closest("[data-ignore]")) act("ignore", {}, "erp.bk.br.ignoredDone");
    const voucher = event.target.closest("[data-open-voucher]");
    if (voucher) erpBooks.openVoucher(voucher.dataset.openVoucher, { changed: load });
  });
  $("brWinBody").addEventListener("submit", async (event) => {
    if (event.target.id !== "brVoucherForm" || !state.open) return;
    event.preventDefault();
    if (!$("brVoucherLedger").value) return;
    event.target.querySelector('button[type="submit"]').disabled = true;
    await act("voucher", { ledgerId: $("brVoucherLedger").value, narration: $("brVoucherNarration").value.trim() }, "erp.bk.br.voucherDone");
  });

  // --- the page ------------------------------------------------------------------------------------------------
  erpBooks.modal($("brModal"), closeImport);
  erpBooks.modal($("brWin"), closeLine);
  $("brLines").addEventListener("click", (event) => {
    const row = event.target.closest("[data-line]");
    if (row) openLine(row.dataset.line);
  });
  $("brLines").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-line]");
    if (row && event.key === "Enter") openLine(row.dataset.line);
  });
  $("brBook").addEventListener("click", (event) => {
    const row = event.target.closest("[data-voucher]");
    if (row) erpBooks.openVoucher(row.dataset.voucher, { changed: load });
  });
  $("brLedger").addEventListener("change", load);
  $("brTo").addEventListener("change", load);
  $("brShow").addEventListener("change", () => state.data && renderLines());
  $("brImport").addEventListener("click", openImport);
  $("brImport").hidden = !may("create");

  crmI18n.ready.then(async () => {
    $("brTo").value = erpBooks.today();
    $("brTo").max = erpBooks.today();
    try {
      state.ledgers = await crmApi("/erp/books/bank");
    } catch (error) {
      $("brLines").innerHTML = erpBooks.emptyHtml(erpBooks.blockedText(error));
      $("brImport").hidden = true;
      return;
    }
    $("brLedger").innerHTML = state.ledgers.map((l) => erpBuy.opt(l.id, l.bank?.bankName && l.bank.bankName !== l.name ? `${l.name} · ${l.bank.bankName}` : l.name, String(l.id) === params.get("ledger"))).join("");
    if (!state.ledgers.length) {
      $("brLines").innerHTML = erpBooks.emptyHtml(t("erp.bk.br.noBank"));
      $("brImport").hidden = true;
      return;
    }
    await load();
  });
})();
