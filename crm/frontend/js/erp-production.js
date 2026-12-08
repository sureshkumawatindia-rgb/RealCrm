/**
 * erp-production.js — agreem360 ERP → Production (D162; docs/ERP.md section 8): production orders —
 * plan a quantity of a product from its bill of materials (what it needs, against the stock there
 * is), issue the raw material out of a godown (in parts, or all), and finish: what was made comes
 * into a godown at its cost — the materials used (more issued, or what was left over back into
 * stock), less the scrap, plus the other costs — with its cost per unit. Cancel (the materials come
 * back) or undo a finished order (what was made goes out again).
 * GET/POST /erp/production, GET /erp/production/:id, POST …/issue, …/finish, …/cancel; GET /erp/boms.
 */
(function erpProduction() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const { money, may, qtyUnit, statusBadge } = erpMake;
  const { params } = erpBuy;
  const state = { page: 1, items: [], ctx: null, product: null, boms: [], bom: null, open: null, mode: "", timer: null };
  const OPEN = ["planned", "in_progress"];
  let costs = null;

  // --- the list --------------------------------------------------------------------------------------
  function kpisHtml(s) {
    const kpi = (label, value, cls = "") => `<div class="stat-card ${cls}"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`;
    return `<div class="stat-grid erp-kpis mf-kpis">
      ${kpi(t("erp.mf.kpi.planned"), String(s.planned))}
      ${kpi(t("erp.mf.kpi.inProgress"), String(s.inProgress), s.inProgress ? "warning" : "")}
      ${kpi(t("erp.mf.kpi.finished"), String(s.finishedThisMonth))}
      ${kpi(t("erp.mf.kpi.made"), money(s.madeThisMonthPaise), "success")}
    </div>`;
  }

  function renderList(more) {
    $("prTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.mf.col.number"))}</th><th>${escapeHtml(t("erp.mf.col.plannedOn"))}</th><th>${escapeHtml(t("erp.mf.col.product"))}</th><th class="num">${escapeHtml(t("erp.mf.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.mf.col.unitCost"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
          <tbody>${state.items.map((o) => `<tr data-open="${escapeHtml(o.id)}" tabindex="0"${o.status === "cancelled" ? ' class="is-undone"' : ""}>
            <td><b translate="no">${escapeHtml(o.number)}</b>${o.bomName ? `<small class="erp-sub">${escapeHtml(o.bomName)}</small>` : ""}</td>
            <td>${escapeHtml(erpFmt.day(o.plannedOn))}</td>
            <td>${escapeHtml(o.name)}</td>
            <td class="num">${escapeHtml(o.status === "completed" ? qtyUnit(o.madeQty, o.unit) : qtyUnit(o.plannedQty, o.unit))}${o.status === "completed" && o.madeQty !== o.plannedQty ? `<small class="erp-sub">${escapeHtml(t("erp.mf.ofPlanned", { qty: erpFmt.qty(o.plannedQty) }))}</small>` : ""}</td>
            <td class="num">${o.status === "completed" ? escapeHtml(money(o.cost.unitCostPaise)) : "—"}</td>
            <td>${statusBadge(o.status)}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("prQ").value.trim() || $("prStatus").value !== "open" ? "erp.mf.pr.noneFound" : "erp.mf.pr.empty"))}</p>`;
    $("prMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const query = new URLSearchParams({ page: String(state.page), limit: String(LIMIT) });
    if ($("prStatus").value) query.set("status", $("prStatus").value);
    if ($("prQ").value.trim()) query.set("q", $("prQ").value.trim());
    try {
      const data = await crmApi(`/erp/production?${query}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      $("prKpis").innerHTML = kpisHtml(data.summary);
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("prKpis").innerHTML = "";
      $("prTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpMake.blockedText(error))}</p>`;
      $("prAdd").hidden = true;
    }
  }

  // --- plan production -------------------------------------------------------------------------------
  function renderNeeds() {
    const bom = state.bom;
    const quantity = Number($("prQty").value) || 0;
    $("prQtyUnit").textContent = state.product?.unit || "";
    if (!state.product) {
      $("prNeeds").innerHTML = "";
      return;
    }
    if (!state.boms.length) {
      $("prNeeds").innerHTML = `<p class="erp-missing">${escapeHtml(t("erp.mf.pr.noBom", { name: state.product.name }))} ${may("create") ? `<a href="erp-bom.html?new=1&productId=${encodeURIComponent(state.product.id)}">${escapeHtml(t("erp.mf.pr.makeBom"))}</a>` : ""}</p>`;
      return;
    }
    if (!bom) {
      $("prNeeds").innerHTML = "";
      return;
    }
    const factor = quantity / (bom.outputQty || 1);
    const rows = bom.items.map((i) => {
      const need = Math.round(i.quantity * factor * 1000) / 1000;
      const short = i.inStock != null && i.inStock + 0.0005 < need;
      return `<tr class="buy-line">
        <td class="buy-item"><b>${escapeHtml(i.name)}</b></td>
        <td class="num" data-label="${escapeHtml(t("erp.mf.col.needed"))}">${escapeHtml(qtyUnit(need, i.unit))}</td>
        <td class="num${short ? " is-out" : ""}" data-label="${escapeHtml(t("erp.mf.col.inStock"))}">${i.inStock != null ? escapeHtml(qtyUnit(i.inStock, i.unit)) : "—"}${short ? `<small class="erp-sub is-out">${escapeHtml(t("erp.mf.short", { qty: qtyUnit(Math.round((need - i.inStock) * 1000) / 1000, i.unit) }))}</small>` : ""}</td>
      </tr>`;
    }).join("");
    $("prNeeds").innerHTML = `<h4 class="erp-item-h">${escapeHtml(t("erp.mf.pr.needs"))}</h4>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.mf.col.material"))}</th><th class="num">${escapeHtml(t("erp.mf.col.needed"))}</th><th class="num">${escapeHtml(t("erp.mf.col.inStock"))}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <p class="report-note">${escapeHtml(t("erp.mf.pr.costAbout", { cost: money(bom.cost.unitCostPaise), unit: state.product.unit || "" }))}</p>`;
  }

  async function pickBom(id) {
    state.bom = null;
    renderNeeds();
    if (!id) return;
    try {
      state.bom = await crmApi(`/erp/boms/${encodeURIComponent(id)}`);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
    renderNeeds();
  }

  async function setProduct(product, bomId = "") {
    state.product = product;
    state.boms = [];
    state.bom = null;
    $("prProduct").value = product ? product.name : "";
    $("prBom").innerHTML = "";
    $("prBomRow").hidden = true;
    if (!product) {
      renderNeeds();
      return;
    }
    try {
      state.boms = (await crmApi(`/erp/boms?productId=${encodeURIComponent(product.id)}&limit=20`)).items;
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
    const chosen = state.boms.find((b) => b.id === bomId) || state.boms.find((b) => b.isDefault) || state.boms[0];
    $("prBom").innerHTML = state.boms.map((b) => erpBuy.opt(b.id, b.isDefault ? t("erp.mf.bomDefault", { name: b.name || t("erp.mf.bom.unnamed") }) : b.name || t("erp.mf.bom.unnamed"), b === chosen)).join("");
    $("prBomRow").hidden = !state.boms.length;
    await pickBom(chosen?.id);
  }

  async function openForm({ productId = "", bomId = "" } = {}) {
    try {
      state.ctx = await erpMake.context();
    } catch (error) {
      showToast(erpMake.blockedText(error), "error");
      return;
    }
    const main = state.ctx.godowns.find((g) => g.isDefault)?.id;
    $("prFrom").innerHTML = erpBuy.godownOptions(state.ctx.godowns, main);
    $("prInto").innerHTML = erpBuy.godownOptions(state.ctx.godowns, main);
    $("prGodowns").hidden = state.ctx.godowns.length < 2;
    $("prQty").value = "1";
    $("prDate").value = erpFmt.indiaToday();
    $("prNotes").value = "";
    $("prError").hidden = true;
    await setProduct(null);
    $("prModal").classList.add("open");
    $("prProduct").focus();
    if (productId) {
      const [product] = await crmApi(`/erp/production/products?ids=${encodeURIComponent(productId)}`).catch(() => []);
      if (product) await setProduct(product, bomId);
      $("prQty").focus();
      $("prQty").select();
    }
  }
  const closeForm = () => $("prModal").classList.remove("open");

  erpMake.productPicker($("prProduct"), $("prProductList"), (product) => setProduct(product), { keep: true });
  $("prBom").addEventListener("change", () => pickBom($("prBom").value));
  $("prQty").addEventListener("input", renderNeeds);

  $("prForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const quantity = Number($("prQty").value);
    const problem = !state.product ? "erp.mf.pr.productNeeded" : !state.boms.length ? "erp.mf.pr.bomNeeded" : !(quantity > 0) ? "erp.mf.pr.qtyNeeded" : "";
    if (problem) {
      $("prError").textContent = t(problem, { name: state.product?.name || "" });
      $("prError").hidden = false;
      return;
    }
    $("prSave").disabled = true;
    try {
      const order = await crmApi("/erp/production", jsonRequest("POST", {
        productId: state.product.id, bomId: $("prBom").value || undefined, quantity, plannedOn: $("prDate").value || undefined,
        materialGodownId: $("prFrom").value || undefined, outputGodownId: $("prInto").value || undefined, notes: $("prNotes").value.trim(),
      }));
      closeForm();
      showToast(t("erp.mf.pr.made", { number: order.number }), "success");
      await load();
      openWindow(order.id);
    } catch (error) {
      $("prError").textContent = apiErrorMessage(error, t("erp.mf.failed"));
      $("prError").hidden = false;
    } finally {
      $("prSave").disabled = false;
    }
  });

  // --- an order's window -------------------------------------------------------------------------------
  const usedDefault = (l) => (l.usedQty > 0 ? l.usedQty : l.plannedQty);

  function materialsHtml(o) {
    const open = OPEN.includes(o.status);
    const issuing = state.mode === "issue";
    const finishing = state.mode === "finish";
    const head = [
      ["erp.mf.col.material", ""], ["erp.mf.col.planned", "num"], ["erp.mf.col.issued", "num"],
      ...(o.materials.some((l) => l.returnedQty) ? [["erp.mf.col.back", "num"]] : []),
      ...(open ? [["erp.mf.col.inGodown", "num"]] : [["erp.mf.col.used", "num"], ["erp.mf.col.cost", "num"]]),
      ...(issuing ? [["erp.mf.col.issueNow", "num"]] : []),
      ...(finishing ? [["erp.mf.col.usedIn", "num"]] : []),
    ];
    const cell = (key, html, cls = "num") => `<td class="${cls}" data-label="${escapeHtml(t(key))}">${html}</td>`;
    const input = (attr, value, label) => `<input type="number" ${attr} min="0" step="any" inputmode="decimal" value="${escapeHtml(String(value))}" aria-label="${escapeHtml(label)}" />`;
    return `<div class="report-table buy-lines mf-materials"><table>
      <thead><tr>${head.map(([key, cls]) => `<th class="${cls}">${escapeHtml(t(key))}</th>`).join("")}</tr></thead>
      <tbody>${o.materials.map((l) => `<tr class="buy-line" data-line="${escapeHtml(l.id)}">
        <td class="buy-item"><b>${escapeHtml(l.name)}</b>${l.tracking && l.tracking !== "none" ? `<small class="erp-sub">${escapeHtml(t(l.tracking === "batch" ? "erp.mf.byBatch" : "erp.mf.bySerial"))}</small>` : ""}</td>
        ${cell("erp.mf.col.planned", escapeHtml(qtyUnit(l.plannedQty, l.unit)))}
        ${cell("erp.mf.col.issued", l.issuedQty ? escapeHtml(erpFmt.qty(l.issuedQty)) : "—")}
        ${o.materials.some((x) => x.returnedQty) ? cell("erp.mf.col.back", l.returnedQty ? escapeHtml(erpFmt.qty(l.returnedQty)) : "—") : ""}
        ${open
    ? cell("erp.mf.col.inGodown", escapeHtml(erpFmt.qty(l.inStock)), `num${l.inStock + 0.0005 < l.toIssueQty ? " is-out" : ""}`)
    : `${cell("erp.mf.col.used", escapeHtml(qtyUnit(l.usedQty, l.unit)))}${cell("erp.mf.col.cost", escapeHtml(money(l.valuePaise)))}`}
        ${issuing ? cell("erp.mf.col.issueNow", input("data-issue-qty", l.toIssueQty || "", t("erp.mf.col.issueNow"))) : ""}
        ${finishing ? cell("erp.mf.col.usedIn", input("data-used-qty", usedDefault(l), t("erp.mf.col.usedIn"))) : ""}
      </tr>`).join("")}</tbody>
    </table></div>`;
  }

  function finishHtml(o) {
    const tracking = o.product?.tracking || "none";
    return `<form id="pfForm" class="mf-finish" novalidate>
      <h4 class="erp-item-h">${escapeHtml(t("erp.mf.fin.title"))}</h4>
      <div class="field-row">
        <div class="field"><label for="pfMade">${escapeHtml(t("erp.mf.fin.made", { unit: o.unit }))}</label><input id="pfMade" type="number" min="0" step="any" inputmode="decimal" value="${escapeHtml(String(o.plannedQty))}" /></div>
        <div class="field"><label for="pfRejected">${escapeHtml(t("erp.mf.fin.rejected"))}</label><input id="pfRejected" type="number" min="0" step="any" inputmode="decimal" value="" placeholder="0" /></div>
      </div>
      ${tracking === "batch" ? `<div class="field-row">
        <div class="field"><label for="pfBatch">${escapeHtml(t("erp.mf.fin.batch"))}</label><input id="pfBatch" type="text" maxlength="40" spellcheck="false" /></div>
        <div class="field"><label for="pfExpiry">${escapeHtml(t("erp.mf.fin.expiry"))}</label><input id="pfExpiry" type="date" /></div>
      </div>` : ""}
      ${tracking === "serial" ? `<div class="field"><label for="pfSerials">${escapeHtml(t("erp.mf.fin.serials"))}</label><textarea id="pfSerials" rows="2" spellcheck="false" placeholder="${escapeHtml(t("erp.sell.serialsPh"))}"></textarea></div>` : ""}
      <p class="bk-hint">${escapeHtml(t("erp.mf.fin.usedHint"))}</p>
      ${o.scrap.length ? `<h4 class="erp-item-h">${escapeHtml(t("erp.mf.bom.scrapTitle"))}</h4>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.mf.col.scrap"))}</th><th class="num">${escapeHtml(t("erp.mf.col.planned"))}</th><th class="num">${escapeHtml(t("erp.mf.col.intoStock"))}</th><th class="num">${escapeHtml(t("erp.mf.col.valueEach"))}</th></tr></thead>
        <tbody>${o.scrap.map((s) => `<tr class="buy-line" data-scrap="${escapeHtml(s.productId)}">
          <td class="buy-item"><b>${escapeHtml(s.name)}</b></td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.planned"))}">${escapeHtml(qtyUnit(s.plannedQty, s.unit))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.intoStock"))}"><input type="number" data-scrap-qty min="0" step="any" inputmode="decimal" value="${escapeHtml(String(s.plannedQty))}" aria-label="${escapeHtml(t("erp.mf.col.intoStock"))}" /></td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.valueEach"))}"><input type="text" data-scrap-value inputmode="decimal" value="" placeholder="${escapeHtml(t("erp.mf.atCost"))}" aria-label="${escapeHtml(t("erp.mf.col.valueEach"))}" /></td>
        </tr>`).join("")}</tbody>
      </table></div>` : ""}
      <h4 class="erp-item-h">${escapeHtml(t("erp.mf.otherCosts"))}</h4>
      <p class="bk-hint">${escapeHtml(t("erp.mf.otherHint"))}</p>
      <div id="pfCosts" class="mf-costs"></div>
      <div class="data-actions">
        <button class="btn btn-outline btn-sm" type="button" data-mode-off>${escapeHtml(t("common.cancel"))}</button>
        <button class="btn btn-primary btn-sm" type="submit" id="pfSave"><i class="fa-solid fa-check"></i> ${escapeHtml(t("erp.mf.fin.save"))}</button>
      </div>
    </form>`;
  }

  function windowHtml(o) {
    const open = OPEN.includes(o.status);
    const issuing = state.mode === "issue";
    const finishing = state.mode === "finish";
    const day = (value) => (value ? erpFmt.day(value) : "—");
    const moves = o.moves.filter((m) => !m.reverses);
    return `
      <div class="erp-item-actions">
        ${open && !state.mode && may("create") ? `<button class="btn btn-outline btn-sm" type="button" data-mode="issue"><i class="fa-solid fa-dolly"></i> ${escapeHtml(t("erp.mf.issue"))}</button>
        <button class="btn btn-primary btn-sm" type="button" data-mode="finish"><i class="fa-solid fa-flag-checkered"></i> ${escapeHtml(t("erp.mf.finish"))}</button>` : ""}
        ${o.status !== "cancelled" && !state.mode && may("delete") ? `<button class="btn btn-outline btn-sm" type="button" data-cancel>${escapeHtml(t(o.status === "completed" ? "erp.mf.undo" : "erp.mf.cancel"))}</button>` : ""}
        ${o.bomId ? `<a class="btn btn-outline btn-sm" href="erp-bom.html?id=${encodeURIComponent(o.bomId)}">${escapeHtml(t("erp.mf.openBom"))}</a>` : ""}
      </div>
      ${o.status === "cancelled" ? `<p class="erp-missing">${escapeHtml(t("erp.mf.cancelledNote", { date: day(o.cancelledAt), reason: o.cancelReason || "—" }))}</p>` : ""}
      <form id="piForm" novalidate>
        <h4 class="erp-item-h">${escapeHtml(t(open ? "erp.mf.rawMaterial" : "erp.mf.rawUsed"))}</h4>
        ${materialsHtml(o)}
        ${issuing ? `<p class="bk-hint">${escapeHtml(t("erp.mf.issueHint", { godown: o.materialGodownName }))}</p>
        <div class="data-actions">
          <button class="btn btn-outline btn-sm" type="button" data-mode-off>${escapeHtml(t("common.cancel"))}</button>
          <button class="btn btn-primary btn-sm" type="submit" id="piSave">${escapeHtml(t("erp.mf.issueSave"))}</button>
        </div>` : ""}
      </form>
      ${finishing ? finishHtml(o) : ""}
      ${o.status === "completed" ? erpMake.costHtml(o.cost, { quantity: o.madeQty, unit: o.unit, cls: "buy-totals--window" }) : ""}
      ${open && !finishing ? `<p class="report-note">${escapeHtml([o.issuedValuePaise ? t("erp.mf.issuedValue", { value: money(o.issuedValuePaise) }) : "", t("erp.mf.pr.costAbout", { cost: money(o.estimate.unitCostPaise), unit: o.unit })].filter(Boolean).join(" · "))}</p>` : ""}
      ${moves.length && !state.mode ? `<h4 class="erp-item-h">${escapeHtml(t("erp.mf.stockLines"))}</h4>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.mf.col.product"))}</th><th>${escapeHtml(t("erp.dn.date"))}</th><th>${escapeHtml(t("erp.mf.col.entry"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.mf.col.value"))}</th></tr></thead>
        <tbody>${o.moves.map((m) => `<tr class="buy-line${m.reverses ? " is-undone" : ""}">
          <td class="buy-item"><b>${escapeHtml(m.name)}</b>${m.batchNo ? `<small class="erp-sub">${escapeHtml(m.batchNo)}</small>` : ""}</td>
          <td data-label="${escapeHtml(t("erp.dn.date"))}">${escapeHtml(erpFmt.day(m.at))}</td>
          <td data-label="${escapeHtml(t("erp.mf.col.entry"))}">${escapeHtml(erpFmt.kind(m.kind))}</td>
          <td class="num ${m.quantity > 0 ? "is-in" : "is-out"}" data-label="${escapeHtml(t("erp.col.quantity"))}">${escapeHtml(erpFmt.signed(m.quantity))} <small>${escapeHtml(m.unit)}</small></td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.value"))}">${escapeHtml(money(m.valuePaise))}</td>
        </tr>`).join("")}</tbody>
      </table></div>` : ""}
      ${state.mode ? "" : `<h4 class="erp-item-h">${escapeHtml(t("erp.sup.details"))}</h4>
      <dl class="buy-facts">
        <dt>${escapeHtml(t("erp.mf.bom.one"))}</dt><dd>${escapeHtml(o.bomName || t("erp.mf.bom.unnamed"))}</dd>
        <dt>${escapeHtml(t("erp.mf.from"))}</dt><dd>${escapeHtml(o.materialGodownName || "—")}</dd>
        <dt>${escapeHtml(t("erp.mf.into"))}</dt><dd>${escapeHtml(o.outputGodownName || "—")}</dd>
        <dt>${escapeHtml(t("erp.mf.col.plannedOn"))}</dt><dd>${escapeHtml(day(o.plannedOn))}</dd>
        ${o.startedAt ? `<dt>${escapeHtml(t("erp.mf.started"))}</dt><dd>${escapeHtml(day(o.startedAt))}</dd>` : ""}
        ${o.completedAt ? `<dt>${escapeHtml(t("erp.mf.finishedOn"))}</dt><dd>${escapeHtml(day(o.completedAt))}</dd>` : ""}
        ${o.rejectedQty ? `<dt>${escapeHtml(t("erp.mf.fin.rejected"))}</dt><dd>${escapeHtml(qtyUnit(o.rejectedQty, o.unit))}</dd>` : ""}
        ${o.batchNo ? `<dt>${escapeHtml(t("erp.mf.fin.batch"))}</dt><dd>${escapeHtml([o.batchNo, o.expiry && erpFmt.day(o.expiry)].filter(Boolean).join(" · "))}</dd>` : ""}
        ${o.serials.length ? `<dt>${escapeHtml(t("erp.mf.fin.serials"))}</dt><dd>${escapeHtml(o.serials.join(", "))}</dd>` : ""}
        ${o.notes ? `<dt>${escapeHtml(t("erp.sup.notes"))}</dt><dd>${escapeHtml(o.notes)}</dd>` : ""}
        <dt>${escapeHtml(t("erp.mf.plannedBy"))}</dt><dd>${escapeHtml(o.createdByName || "—")}</dd>
      </dl>`}`;
  }

  function render() {
    const o = state.open;
    $("prWinTitle").textContent = `${o.number} · ${o.name}`;
    $("prWinFacts").innerHTML = [
      escapeHtml(o.status === "completed" ? t("erp.mf.madeAt", { qty: qtyUnit(o.madeQty, o.unit), cost: money(o.cost.unitCostPaise) }) : t("erp.mf.toMake", { qty: qtyUnit(o.plannedQty, o.unit) })),
      escapeHtml(erpFmt.day(o.completedAt || o.plannedOn)),
      statusBadge(o.status),
    ].join(" · ");
    $("prWinBody").innerHTML = windowHtml(o);
    if (state.mode === "finish") {
      costs = erpMake.costsEditor($("pfCosts"), o.otherCosts);
      $("pfMade").focus();
      $("pfMade").select();
    } else if (state.mode === "issue") {
      $("prWinBody").querySelector("[data-issue-qty]")?.focus();
    }
  }

  async function openWindow(id, mode = "") {
    try {
      state.open = await crmApi(`/erp/production/${encodeURIComponent(id)}`);
      state.mode = OPEN.includes(state.open.status) ? mode : "";
      render();
      $("prWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("prWin").classList.remove("open");
    state.open = null;
    state.mode = "";
  };

  async function act(path, body, doneText) {
    const o = state.open;
    const saving = $("prWinBody").querySelector("[type=submit]");
    if (saving) saving.disabled = true;
    try {
      const result = await crmApi(`/erp/production/${encodeURIComponent(o.id)}/${path}`, jsonRequest("POST", body));
      showToast(doneText(result), "success");
      state.mode = "";
      await load();
      await openWindow(o.id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.mf.failed")), "error");
      if (saving) saving.disabled = false;
    }
  }

  $("prWinBody").addEventListener("click", async (event) => {
    const o = state.open;
    if (!o) return;
    const mode = event.target.closest("[data-mode]");
    if (mode) {
      state.mode = mode.dataset.mode;
      render();
    } else if (event.target.closest("[data-mode-off]")) {
      state.mode = "";
      render();
    } else if (event.target.closest("[data-cancel]")) {
      const reason = window.prompt(t(o.status === "completed" ? "erp.mf.undoAsk" : "erp.mf.cancelAsk", { number: o.number }), "");
      if (reason === null) return;
      await act("cancel", { reason: reason.trim() }, () => t(o.status === "completed" ? "erp.mf.undone" : "erp.mf.cancelled", { number: o.number }));
    }
  });

  $("prWinBody").addEventListener("submit", async (event) => {
    event.preventDefault();
    const o = state.open;
    if (!o) return;
    if (event.target.id === "piForm" && state.mode === "issue") {
      const items = [...event.target.querySelectorAll("tr[data-line]")].map((row) => ({ lineId: row.dataset.line, quantity: Number(row.querySelector("[data-issue-qty]")?.value || 0) })).filter((i) => i.quantity > 0);
      if (!items.length) {
        showToast(t("erp.mf.issueNeeded"), "warning");
        return;
      }
      await act("issue", { items }, () => t("erp.mf.issued", { number: o.number }));
    } else if (event.target.id === "pfForm") {
      const madeQty = Number($("pfMade").value);
      if (!(madeQty > 0)) {
        showToast(t("erp.mf.fin.madeNeeded"), "warning");
        return;
      }
      const problem = costs.problem();
      if (problem) {
        showToast(t(problem), "warning");
        return;
      }
      const materials = [...$("prWinBody").querySelectorAll("#piForm tr[data-line]")].map((row) => ({ lineId: row.dataset.line, usedQty: Math.max(Number(row.querySelector("[data-used-qty]")?.value || 0), 0) }));
      const scrap = [...$("prWinBody").querySelectorAll("#pfForm tr[data-scrap]")].map((row) => {
        const value = erpBuy.toPaise(row.querySelector("[data-scrap-value]").value);
        return { productId: row.dataset.scrap, quantity: Math.max(Number(row.querySelector("[data-scrap-qty]").value || 0), 0), ...(value != null && { unitValuePaise: Math.max(value, 0) }) };
      });
      const serials = ($("pfSerials")?.value || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const body = {
        madeQty, rejectedQty: Math.max(Number($("pfRejected").value || 0), 0), materials, scrap, otherCosts: costs.payload(),
        ...($("pfBatch")?.value.trim() && { batchNo: $("pfBatch").value.trim() }),
        ...($("pfExpiry")?.value && { expiry: $("pfExpiry").value }),
        ...(serials.length && { serials }),
      };
      await act("finish", body, (result) => t("erp.mf.finished", { qty: qtyUnit(result.madeQty, result.unit), name: result.name, cost: money(result.cost.unitCostPaise) }));
    }
  });

  // --- the page -------------------------------------------------------------------------------------
  for (const overlay of [$("prModal"), $("prWin")]) {
    const close = overlay.id === "prModal" ? closeForm : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("prTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("prTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("prQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  $("prStatus").addEventListener("change", () => load());
  $("prMore").addEventListener("click", () => load({ more: true }));
  $("prAdd").addEventListener("click", () => openForm());
  $("prAdd").hidden = !may("create");

  crmI18n.ready.then(async () => {
    await load();
    if (params.get("id")) openWindow(params.get("id"));
    else if (params.get("new") && may("create")) openForm({ productId: params.get("productId") || "", bomId: params.get("bomId") || "" });
  });
})();
