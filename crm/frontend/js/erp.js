/**
 * erp.js — agreem360 ERP's home (D156; Phase 1 of docs/SUITE_10_PHASES_PLAN.md; docs/ERP.md): the
 * whole company's sales today and this month (GST tax invoices less credit notes, and orders
 * booked), money still to come in by age, money to pay suppliers by how late it is (D158), stock,
 * the latest invoices (GET /erp/summary), what
 * comes next in early access, and for owners and admins a sample company to try it (D163). ERP must be on for the company (Settings → Apps) and the member needs
 * its module; otherwise the page says so and how to get it.
 */
(function erpHome() {
  const $ = (id) => document.getElementById(id);
  const rupees = (paise) => `₹${Math.round(Number(paise || 0) / 100).toLocaleString("en-IN")}`;
  const count = (n) => Number(n || 0).toLocaleString("en-IN");
  const plural = (n, key) => t(`${key}.${n === 1 ? "one" : "many"}`, { n: count(n) });
  const day = (iso) => new Date(iso).toLocaleDateString(crmI18n.locale(), { day: "numeric", month: "short" });
  const kpi = (label, value, sub = "", cls = "") => `<div class="stat-card ${cls}"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(String(value))}</div><div class="report-note">${escapeHtml(sub)}</div></div>`;
  // What the next checkpoint of Phase 1 brings: nothing more — stock came in 1B (D157), purchase in 1C
  // (D158), sales in 1D (D159), accounts in 1E (D160) and manufacturing in 1F (D162); 1G makes it ready
  // to ship. The panel shows again when a checkpoint adds a line here.
  const NEXT = [];
  const BUCKETS = ["0-30", "31-60", "60+"];
  const PAY_BUCKETS = ["not_due", "1-30", "31-60", "60+"];

  function kpisHtml({ sales, receivables, payables, stock }) {
    const today = sales.billed.today;
    const month = sales.billed.month;
    return `<div class="stat-grid erp-kpis">
      ${kpi(t("erp.kpi.salesToday"), rupees(today.netPaise), `${plural(today.invoices, "erp.invoices")} · ${plural(sales.booked.today.count, "erp.ordersBooked")}`)}
      ${kpi(t("erp.kpi.salesMonth"), rupees(month.netPaise), `${plural(month.invoices, "erp.invoices")} · ${plural(month.creditNotes, "erp.creditNotes")}`, "success")}
      ${kpi(t("erp.kpi.booked"), rupees(sales.booked.month.totalPaise), plural(sales.booked.month.count, "erp.orders"))}
      ${kpi(t("erp.kpi.due"), rupees(receivables.duePaise), plural(receivables.count, "erp.orders"), receivables.duePaise ? "warning" : "")}
      ${payables ? kpi(t("erp.kpi.toPay"), rupees(payables.duePaise), payables.overduePaise ? t("erp.kpi.toPayLate", { amount: rupees(payables.overduePaise) }) : t("erp.kpi.toPaySub"), payables.overduePaise ? "danger" : "") : ""}
      ${kpi(t("erp.kpi.stockCost"), rupees(stock.valuePaise), stock.tracked ? t("erp.kpi.stockSubLow", { n: count(stock.tracked), low: count(stock.low), out: count(stock.out) }) : t("erp.kpi.stockNone"), stock.low || stock.out ? "warning" : "")}
    </div>
    <p class="report-note erp-note">${escapeHtml(t("erp.salesNoteStock"))}</p>`;
  }

  function dueHtml({ receivables }) {
    const most = Math.max(1, ...BUCKETS.map((b) => receivables.buckets[b].duePaise));
    const rows = BUCKETS.map((b) => {
      const bucket = receivables.buckets[b];
      const width = Math.round((bucket.duePaise / most) * 100);
      return `<li class="erp-bar${b === "60+" && bucket.count ? " is-old" : ""}">
        <span class="erp-bar__label">${escapeHtml(t(`erp.due.${b}`))}</span>
        <span class="erp-bar__track" aria-hidden="true"><span style="width: ${width}%"></span></span>
        <span class="erp-bar__value">${escapeHtml(rupees(bucket.duePaise))} <small>${escapeHtml(plural(bucket.count, "erp.orders"))}</small></span>
      </li>`;
    }).join("");
    return `<div class="panel">
      <div class="panel-head"><h3>${escapeHtml(t("erp.due.title"))}</h3><a href="Orders.html?tab=dues">${escapeHtml(t("erp.due.open"))}</a></div>
      ${receivables.count ? `<ul class="erp-bars">${rows}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.due.none"))}</p>`}
    </div>`;
  }

  // Money to pay suppliers (D158), by how late it is; hidden for a member without the Purchase module.
  function payablesHtml({ payables }) {
    if (!payables) return "";
    const most = Math.max(1, ...PAY_BUCKETS.map((b) => payables.buckets[b].duePaise));
    const rows = PAY_BUCKETS.map((b) => {
      const bucket = payables.buckets[b];
      return `<li class="erp-bar${b === "60+" && bucket.count ? " is-old" : ""}">
        <span class="erp-bar__label">${escapeHtml(t(`erp.payables.bucket.${b}`))}</span>
        <span class="erp-bar__track" aria-hidden="true"><span style="width: ${Math.round((bucket.duePaise / most) * 100)}%"></span></span>
        <span class="erp-bar__value">${escapeHtml(rupees(bucket.duePaise))} <small>${escapeHtml(plural(bucket.count, "erp.payables.bills"))}</small></span>
      </li>`;
    }).join("");
    return `<div class="panel">
      <div class="panel-head"><h3>${escapeHtml(t("erp.payables.title"))}</h3><a href="erp-bills.html?tab=payables">${escapeHtml(t("erp.payables.open"))}</a></div>
      ${payables.count ? `<ul class="erp-bars">${rows}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.payables.none"))}</p>`}
    </div>`;
  }

  function stockHtml({ stock }) {
    const rows = stock.lowest.map((p) => `<li>
      <span><a href="erp-stock.html?product=${encodeURIComponent(p.id)}">${escapeHtml(p.name)}</a></span>
      ${p.quantity <= 0 ? `<span class="badge badge-danger">${escapeHtml(t("products.stock.out"))}</span>` : `<span class="erp-qty">${escapeHtml(count(p.quantity))} ${escapeHtml(p.unit)}</span>`}
    </li>`).join("");
    return `<div class="panel">
      <div class="panel-head"><h3>${escapeHtml(t("erp.stock.title"))}</h3><a href="erp-stock.html">${escapeHtml(t("nav.erpStock"))}</a></div>
      ${stock.lowest.length ? `<ul class="erp-list">${rows}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.stock.none"))}</p>`}
    </div>`;
  }

  function invoicesHtml({ recentInvoices }) {
    const rows = recentInvoices.map((i) => `<li>
      <a href="Orders.html?id=${encodeURIComponent(i.orderId)}"><b>${escapeHtml(i.number)}</b> ${i.kind === "credit_note" ? `<span class="badge badge-neutral">${escapeHtml(t("inv.cnShort"))}</span>` : ""}</a>
      <span class="erp-list__party">${escapeHtml(i.party)}</span>
      <span class="erp-list__right">${escapeHtml(rupees(i.totalPaise))} <small>${escapeHtml(day(i.date))}</small></span>
    </li>`).join("");
    return `<div class="panel">
      <div class="panel-head"><h3>${escapeHtml(t("erp.inv.title"))}</h3></div>
      ${recentInvoices.length ? `<ul class="erp-list erp-list--invoices">${rows}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.inv.none"))}</p>`}
    </div>`;
  }

  function nextHtml() {
    return `<div class="panel erp-next">
      <div class="panel-head"><h3>${escapeHtml(t("erp.next.title"))}</h3></div>
      <ul class="erp-next__list">${NEXT.map(([key, icon]) => `<li><i class="fa-solid ${icon}" aria-hidden="true"></i><div><b>${escapeHtml(t(`erp.next.${key}`))}</b><span>${escapeHtml(t(`erp.next.${key}.text`))}</span></div></li>`).join("")}</ul>
      <p class="report-note">${escapeHtml(t("erp.next.ask"))}</p>
    </div>`;
  }

  // Try ERP with a sample company (1G, D163): owners and admins pick a kind of business — the ten of the
  // website — and move into a company of its own filled the way that business works, so nothing
  // touches this company's stock, books or GST bills. The band on every page leads back.
  const SAMPLE_KINDS = ["manufacturing", "trading", "retail", "pharma", "food", "textile", "engineering", "chemicals", "construction", "jewellery"];
  function sampleHtml() {
    return `<div class="panel erp-sample">
      <div class="panel-head"><h3>${escapeHtml(t("erp.sample.title"))}</h3></div>
      <p>${escapeHtml(t("erp.sample.text"))}</p>
      <div class="erp-sample__row">
        <label>${escapeHtml(t("erp.sample.kind"))}
          <select class="filter" id="erpSampleKind">${SAMPLE_KINDS.map((kind) => `<option value="${kind}">${escapeHtml(t(`lp.prod.erp.field.${kind}.name`))}</option>`).join("")}</select>
        </label>
        <button class="btn btn-primary" type="button" id="erpSampleOpen"><i class="fa-solid fa-flask" aria-hidden="true"></i> <span>${escapeHtml(t("erp.sample.open"))}</span></button>
      </div>
      <p class="erp-sample__note" id="erpSampleNote" hidden></p>
    </div>`;
  }

  function render(data, app, me) {
    $("erpEarly").hidden = app?.status !== "beta";
    $("erpUpdated").textContent = [
      app?.freeDaysLeft != null ? (app.freeDaysLeft > 0 ? plural(app.freeDaysLeft, "apps.freeLeft") : t("apps.freeOver")) : "",
      t("teamlive.updated", { v: new Date(data.at).toLocaleTimeString(crmI18n.locale(), { hour: "numeric", minute: "2-digit" }) }),
    ].filter(Boolean).join(" · ");
    $("erpBody").innerHTML = `
      ${kpisHtml(data)}
      <div class="erp-grid">
        ${dueHtml(data)}
        ${payablesHtml(data)}
        ${stockHtml(data)}
        ${invoicesHtml(data)}
        ${NEXT.length ? nextHtml() : ""}
        ${isOrgManager() && me?.organization && !me.organization.sample ? sampleHtml() : ""}
      </div>`;
  }

  async function switchTo(button, request) {
    button.disabled = true;
    try {
      crmEnterCompany(await request(), "erp.html");
      return true;
    } catch (error) {
      button.disabled = false;
      throw error;
    }
  }

  async function openSample(button) {
    const note = $("erpSampleNote");
    const label = button.querySelector("span");
    note.hidden = true;
    label.textContent = t("erp.sample.busy");
    try {
      await switchTo(button, () => crmApi("/suite/erp/sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: $("erpSampleKind").value }),
      }));
    } catch (error) {
      label.textContent = t("erp.sample.open");
      // One sample at a time: the one they have opens again, or is deleted from inside it.
      const id = error.code === "SAMPLE_EXISTS" ? error.errors?.find((e) => e.field === "organizationId")?.message : "";
      if (!id) {
        showToast(apiErrorMessage(error, t("erp.sample.failed")), "error");
        return;
      }
      note.innerHTML = `<span>${escapeHtml(t("erp.sample.exists"))}</span> <button class="btn btn-outline" type="button" data-sample-id="${escapeHtml(id)}">${escapeHtml(t("erp.sample.openExisting"))}</button>`;
      note.hidden = false;
    }
  }

  $("erpBody").addEventListener("click", (event) => {
    const open = event.target.closest("#erpSampleOpen");
    if (open) {
      openSample(open);
      return;
    }
    const existing = event.target.closest("[data-sample-id]");
    if (!existing) return;
    switchTo(existing, () => crmApi("/auth/switch-organization", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: existing.dataset.sampleId }),
    })).catch((error) => showToast(apiErrorMessage(error, t("set2.couldn-t-switch-company")), "error"));
  });

  // ERP off for the company, or not this member's: say so, and how to get it.
  function blocked(error) {
    const off = error.code === "APP_OFF";
    const text = off ? t(isOrgManager() ? "erp.off.manager" : "erp.off.member") : t("access.noPage", { page: "ERP" });
    $("erpRefresh").hidden = true;
    $("erpBody").innerHTML = `<div class="panel erp-blocked">
      <i class="fa-solid ${off ? "fa-toggle-off" : "fa-lock"}" aria-hidden="true"></i>
      <h3>${escapeHtml(t(off ? "erp.off.title" : "erp.noAccess.title"))}</h3>
      <p>${escapeHtml(text)}</p>
      ${off && isOrgManager() ? `<a class="btn btn-primary" href="Settings.html?tab=apps">${escapeHtml(t("erp.off.open"))}</a>` : ""}
    </div>`;
  }

  async function load() {
    $("erpRefresh").disabled = true;
    try {
      const [data, apps, me] = await Promise.all([crmApi("/erp/summary"), crmApi("/suite").catch(() => []), crmApi("/auth/me").catch(() => null)]);
      render(data, apps.find((a) => a.id === "erp"), me);
    } catch (error) {
      if (error.status === 403) blocked(error);
      else $("erpBody").innerHTML = `<div class="panel"><p class="erp-empty">${escapeHtml(apiErrorMessage(error, t("erp.loadFailed")))}</p></div>`;
    } finally {
      $("erpRefresh").disabled = false;
    }
  }

  $("erpRefresh").addEventListener("click", load);
  load();
})();
