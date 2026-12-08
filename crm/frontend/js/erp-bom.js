/**
 * erp-bom.js — agreem360 ERP → Bills of materials (D162; docs/ERP.md section 8): what it takes to make
 * a product — its raw material, the scrap it leaves, the other costs of making it — and what that
 * comes to per unit at today's stock costs. One is a product's default; archived ones stay for old
 * production orders. Its window plans production from it.
 * GET/POST /erp/boms, GET/PATCH /erp/boms/:id; GET /erp/production/products.
 */
(function erpBoms() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const { money, may, qtyUnit } = erpMake;
  const { params } = erpBuy;
  const state = { page: 1, items: [], editing: null, product: null, lines: [], scrap: [], open: null, timer: null };
  let costs = null;

  const bomTitle = (b) => b.name || t("erp.mf.bom.unnamed");

  function renderList(more) {
    $("bmTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.mf.col.product"))}</th><th class="num">${escapeHtml(t("erp.mf.col.makes"))}</th><th class="num">${escapeHtml(t("erp.mf.col.materials"))}</th><th class="num">${escapeHtml(t("erp.mf.col.unitCost"))}</th><th>${escapeHtml(t("erp.mf.col.changed"))}</th></tr></thead>
          <tbody>${state.items.map((b) => `<tr data-open="${escapeHtml(b.id)}" tabindex="0">
            <td><b>${escapeHtml(b.product?.name || "—")}</b> ${b.isDefault ? `<span class="badge badge-info">${escapeHtml(t("erp.mf.default"))}</span>` : ""}<small class="erp-sub">${escapeHtml(bomTitle(b))}</small></td>
            <td class="num">${escapeHtml(qtyUnit(b.outputQty, b.product?.unit))}</td>
            <td class="num">${escapeHtml(String(b.items.length))}</td>
            <td class="num">${escapeHtml(money(b.cost.unitCostPaise))}${b.cost.noCost.length ? `<small class="erp-sub is-out">${escapeHtml(t("erp.mf.noCostShort"))}</small>` : ""}</td>
            <td>${escapeHtml(erpFmt.day(b.updatedAt))}</td>
          </tr>`).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("bmQ").value.trim() || $("bmShow").value === "archived" ? "erp.mf.bom.noneFound" : "erp.mf.bom.empty"))}</p>`;
    $("bmMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const query = new URLSearchParams({ page: String(state.page), limit: String(LIMIT), active: String($("bmShow").value !== "archived") });
    if ($("bmQ").value.trim()) query.set("q", $("bmQ").value.trim());
    try {
      const data = await crmApi(`/erp/boms?${query}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("bmTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpMake.blockedText(error))}</p>`;
      $("bmAdd").hidden = true;
    }
  }

  // --- the form: a new BOM, or one changed ------------------------------------------------------------
  const lineCost = (line) => Math.round((Number(line.quantity) || 0) * (line.product.unitCostPaise || 0));

  function linesHtml(list, kind) {
    if (!list.length) return `<p class="erp-empty buy-lines__none">${escapeHtml(t(kind === "scrap" ? "erp.mf.bom.noScrap" : "erp.mf.bom.noLines"))}</p>`;
    const head = kind === "scrap" ? ["erp.mf.col.scrap", "erp.mf.col.valueEach", "erp.mf.col.value"] : ["erp.mf.col.material", "erp.mf.col.costEach", "erp.mf.col.cost"];
    return `<div class="report-table buy-lines"><table>
      <thead><tr><th>${escapeHtml(t(head[0]))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t(head[1]))}</th><th class="num">${escapeHtml(t(head[2]))}</th><th><span class="sr-only">${escapeHtml(t("erp.buy.remove"))}</span></th></tr></thead>
      <tbody>${list.map((line, index) => `<tr class="buy-line" data-${kind}="${index}">
        <td class="buy-item"><b>${escapeHtml(line.product.name)}</b>${line.product.quantity != null ? `<small class="erp-sub">${escapeHtml(t("erp.mf.inStockShort", { qty: qtyUnit(line.product.quantity, line.product.unit) }))}</small>` : ""}</td>
        <td class="num mf-qty-cell" data-label="${escapeHtml(t("erp.col.quantity"))}"><span class="mf-qty"><input type="number" data-qty min="0" step="any" inputmode="decimal" value="${escapeHtml(String(line.quantity ?? ""))}" aria-label="${escapeHtml(t("erp.col.quantity"))}" /><span class="buy-unit">${escapeHtml(line.product.unit || "")}</span></span></td>
        <td class="num" data-label="${escapeHtml(t(head[1]))}">${line.product.unitCostPaise ? escapeHtml(money(line.product.unitCostPaise)) : `<span class="is-out">${escapeHtml(t("erp.mf.noCostShort"))}</span>`}</td>
        <td class="num buy-amount" data-label="${escapeHtml(t(head[2]))}" data-cost>${escapeHtml(money(lineCost(line)))}</td>
        <td class="buy-remove"><button type="button" class="icon-btn" data-remove aria-label="${escapeHtml(t("erp.buy.remove"))}"><i class="fa-solid fa-xmark"></i></button></td>
      </tr>`).join("")}</tbody>
    </table></div>`;
  }

  function renderLines() {
    $("bmLines").innerHTML = linesHtml(state.lines, "line");
    $("bmScrapLines").innerHTML = linesHtml(state.scrap, "scrap");
    renderCost();
  }

  function renderCost() {
    const materialPaise = state.lines.reduce((sum, line) => sum + lineCost(line), 0);
    const scrapPaise = state.scrap.reduce((sum, line) => sum + lineCost(line), 0);
    const otherPaise = costs ? costs.totalPaise() : 0;
    const output = Number($("bmOutput").value) || 1;
    const totalPaise = materialPaise - scrapPaise + otherPaise;
    $("bmCost").innerHTML = state.lines.length
      ? erpMake.costHtml({ materialPaise, scrapPaise, otherPaise, totalPaise, unitCostPaise: Math.round(totalPaise / output) }, { quantity: output, unit: state.product?.unit })
      : "";
    $("bmOutputUnit").textContent = state.product?.unit || "";
  }

  function setProduct(product) {
    state.product = product;
    $("bmProduct").value = product ? product.name : "";
    $("bmProductHint").textContent = product ? [product.sku, erpMake.bomsText(product.boms)].filter(Boolean).join(" · ") : "";
    renderCost();
  }

  function addLine(list, product) {
    if (state.product && String(product.id) === String(state.product.id)) {
      showToast(t("erp.mf.bom.notItself"), "warning");
      return;
    }
    if (list.some((line) => String(line.product.id) === String(product.id))) {
      showToast(t("erp.mf.bom.already", { name: product.name }), "warning");
      return;
    }
    list.push({ product, quantity: "" });
    renderLines();
    const kind = list === state.scrap ? "scrap" : "line";
    document.querySelector(`[data-${kind}="${list.length - 1}"] [data-qty]`)?.focus();
  }

  async function openForm(bom = null) {
    state.editing = bom;
    state.product = null;
    state.lines = [];
    state.scrap = [];
    $("bmFormTitle").textContent = t(bom ? "erp.mf.bom.edit" : "erp.mf.bom.new");
    $("bmProduct").disabled = Boolean(bom);
    $("bmName").value = bom?.name || "";
    $("bmOutput").value = bom ? String(bom.outputQty) : "1";
    $("bmDefault").checked = Boolean(bom?.isDefault);
    $("bmDefaultRow").hidden = Boolean(bom?.isDefault);
    $("bmNotes").value = bom?.notes || "";
    $("bmError").hidden = true;
    if (bom) {
      const product = { ...bom.product, boms: 1 };
      const asProduct = (line) => ({ id: line.productId, name: line.name, unit: line.unit, unitCostPaise: line.unitCostPaise ?? line.unitValuePaise, quantity: line.inStock ?? null });
      state.lines = bom.items.map((line) => ({ product: asProduct(line), quantity: line.quantity }));
      state.scrap = bom.scrap.map((line) => ({ product: asProduct(line), quantity: line.quantity }));
      setProduct(product);
      $("bmProductHint").textContent = "";
    } else {
      setProduct(null);
    }
    costs = erpMake.costsEditor($("bmCosts"), bom?.otherCosts || [], renderCost);
    $("bmScrapBox").open = Boolean(state.scrap.length);
    renderLines();
    $("bmModal").classList.add("open");
    (bom ? $("bmPick") : $("bmProduct")).focus();
  }
  const closeForm = () => $("bmModal").classList.remove("open");

  erpMake.productPicker($("bmProduct"), $("bmProductList"), setProduct, { keep: true });
  erpMake.productPicker($("bmPick"), $("bmPickList"), (product) => addLine(state.lines, product));
  erpMake.productPicker($("bmScrapPick"), $("bmScrapPickList"), (product) => {
    if (product.tracking === "serial") {
      showToast(t("erp.mf.bom.scrapSerial", { name: product.name }), "warning");
      return;
    }
    addLine(state.scrap, product);
  });

  for (const [root, list] of [[$("bmLines"), () => state.lines], [$("bmScrapLines"), () => state.scrap]]) {
    root.addEventListener("input", (event) => {
      const row = event.target.closest("tr.buy-line");
      if (!row || !event.target.matches("[data-qty]")) return;
      const line = list()[Number(row.dataset.line ?? row.dataset.scrap)];
      line.quantity = event.target.value;
      row.querySelector("[data-cost]").textContent = money(lineCost(line));
      renderCost();
    });
    root.addEventListener("click", (event) => {
      const row = event.target.closest("tr.buy-line");
      if (!row || !event.target.closest("[data-remove]")) return;
      list().splice(Number(row.dataset.line ?? row.dataset.scrap), 1);
      renderLines();
    });
  }
  $("bmOutput").addEventListener("input", renderCost);

  $("bmForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const output = Number($("bmOutput").value);
    const wrongQty = [...state.lines, ...state.scrap].some((line) => !(Number(line.quantity) > 0));
    const problem = !state.product ? "erp.mf.bom.productNeeded" : !state.lines.length ? "erp.mf.bom.linesNeeded" : wrongQty ? "erp.mf.bom.qtyNeeded" : !(output > 0) ? "erp.mf.bom.outputNeeded" : costs.problem();
    if (problem) {
      $("bmError").textContent = t(problem);
      $("bmError").hidden = false;
      return;
    }
    const body = {
      name: $("bmName").value.trim(), outputQty: output, notes: $("bmNotes").value.trim(), otherCosts: costs.payload(),
      items: state.lines.map((line) => ({ productId: line.product.id, quantity: Number(line.quantity) })),
      scrap: state.scrap.map((line) => ({ productId: line.product.id, quantity: Number(line.quantity) })),
      ...($("bmDefault").checked && { isDefault: true }),
    };
    $("bmSave").disabled = true;
    try {
      const bom = state.editing
        ? await crmApi(`/erp/boms/${encodeURIComponent(state.editing.id)}`, jsonRequest("PATCH", body))
        : await crmApi("/erp/boms", jsonRequest("POST", { productId: state.product.id, ...body }));
      closeForm();
      showToast(t(state.editing ? "erp.mf.bom.saved" : "erp.mf.bom.made", { name: bom.product?.name || "" }), "success");
      await load();
      openWindow(bom.id);
    } catch (error) {
      $("bmError").textContent = apiErrorMessage(error, t("erp.mf.failed"));
      $("bmError").hidden = false;
    } finally {
      $("bmSave").disabled = false;
    }
  });

  // --- a BOM's window ----------------------------------------------------------------------------------
  function windowHtml(b) {
    const unit = b.product?.unit || "";
    const planUrl = `erp-production.html?new=1&productId=${encodeURIComponent(b.productId)}&bomId=${encodeURIComponent(b.id)}`;
    return `
      <div class="erp-item-actions">
        ${b.active && b.product && may("create") ? `<a class="btn btn-primary btn-sm" href="${planUrl}"><i class="fa-solid fa-industry"></i> ${escapeHtml(t("erp.mf.plan"))}</a>` : ""}
        ${b.active && b.product && may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-edit><i class="fa-solid fa-pen"></i> ${escapeHtml(t("erp.mf.bom.change"))}</button>` : ""}
        ${b.active && !b.isDefault && may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-default>${escapeHtml(t("erp.mf.bom.makeDefault"))}</button>` : ""}
        ${may("edit") ? `<button class="btn btn-outline btn-sm" type="button" data-active="${b.active ? "off" : "on"}">${escapeHtml(t(b.active ? "erp.mf.bom.archive" : "erp.mf.bom.unarchive"))}</button>` : ""}
      </div>
      ${b.active ? "" : `<p class="erp-missing">${escapeHtml(t("erp.mf.bom.archivedNote"))}</p>`}
      <h4 class="erp-item-h">${escapeHtml(t("erp.mf.bom.materialsFor", { qty: qtyUnit(b.outputQty, unit) }))}</h4>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.mf.col.material"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.mf.col.costEach"))}</th><th class="num">${escapeHtml(t("erp.mf.col.cost"))}</th><th class="num">${escapeHtml(t("erp.mf.col.inStock"))}</th></tr></thead>
        <tbody>${b.items.map((i) => `<tr class="buy-line">
          <td class="buy-item"><b>${escapeHtml(i.name || t("erp.mf.gone"))}</b>${i.note ? `<small class="erp-sub">${escapeHtml(i.note)}</small>` : ""}</td>
          <td class="num" data-label="${escapeHtml(t("erp.col.quantity"))}">${escapeHtml(qtyUnit(i.quantity, i.unit))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.costEach"))}">${i.unitCostPaise ? escapeHtml(money(i.unitCostPaise)) : `<span class="is-out">${escapeHtml(t("erp.mf.noCostShort"))}</span>`}</td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.cost"))}">${escapeHtml(money(i.costPaise))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.inStock"))}">${i.inStock != null ? escapeHtml(qtyUnit(i.inStock, i.unit)) : "—"}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      ${b.scrap.length ? `<h4 class="erp-item-h">${escapeHtml(t("erp.mf.bom.scrapTitle"))}</h4>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.mf.col.scrap"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.mf.col.valueEach"))}</th><th class="num">${escapeHtml(t("erp.mf.col.value"))}</th></tr></thead>
        <tbody>${b.scrap.map((s) => `<tr class="buy-line">
          <td class="buy-item"><b>${escapeHtml(s.name || t("erp.mf.gone"))}</b></td>
          <td class="num" data-label="${escapeHtml(t("erp.col.quantity"))}">${escapeHtml(qtyUnit(s.quantity, s.unit))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.valueEach"))}">${escapeHtml(money(s.unitValuePaise))}</td>
          <td class="num" data-label="${escapeHtml(t("erp.mf.col.value"))}">${escapeHtml(money(s.valuePaise))}</td>
        </tr>`).join("")}</tbody>
      </table></div>` : ""}
      ${b.otherCosts.length ? `<h4 class="erp-item-h">${escapeHtml(t("erp.mf.otherCosts"))}</h4>
      <dl class="buy-facts">${b.otherCosts.map((c) => `<dt>${escapeHtml(c.name)}</dt><dd>${escapeHtml(money(c.amountPaise))}</dd>`).join("")}</dl>` : ""}
      ${erpMake.costHtml(b.cost, { quantity: b.outputQty, unit, cls: "buy-totals--window" })}
      <p class="report-note">${escapeHtml(t(b.cost.noCost.length ? "erp.mf.bom.noCostNote" : "erp.mf.bom.costNote", { names: b.cost.noCost.join(", ") }))}</p>
      ${b.orders?.length ? `<h4 class="erp-item-h">${escapeHtml(t("erp.mf.bom.orders"))}</h4>
      <ul class="erp-list mf-orders">${b.orders.map((o) => `<li>
        <a href="erp-production.html?id=${encodeURIComponent(o.id)}"><b translate="no">${escapeHtml(o.number)}</b></a>
        <span class="erp-list__party">${escapeHtml(o.status === "completed" ? t("erp.mf.madeAt", { qty: qtyUnit(o.madeQty, o.unit), cost: money(o.unitCostPaise) }) : qtyUnit(o.plannedQty, o.unit))}</span>
        <span class="erp-list__right">${erpMake.statusBadge(o.status)}</span>
      </li>`).join("")}</ul>` : ""}
      ${b.notes ? `<h4 class="erp-item-h">${escapeHtml(t("erp.sup.notes"))}</h4><p class="mf-notes">${escapeHtml(b.notes)}</p>` : ""}`;
  }

  async function openWindow(id) {
    try {
      const b = await crmApi(`/erp/boms/${encodeURIComponent(id)}`);
      state.open = b;
      $("bmWinTitle").textContent = `${b.product?.name || t("erp.mf.gone")} · ${bomTitle(b)}`;
      $("bmWinFacts").innerHTML = [
        escapeHtml(t("erp.mf.makesLine", { qty: qtyUnit(b.outputQty, b.product?.unit) })),
        escapeHtml(t("erp.mf.perUnitLine", { cost: money(b.cost.unitCostPaise) })),
        b.isDefault ? `<span class="badge badge-info">${escapeHtml(t("erp.mf.default"))}</span>` : "",
      ].filter(Boolean).join(" · ");
      $("bmWinBody").innerHTML = windowHtml(b);
      $("bmWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("bmWin").classList.remove("open");
    state.open = null;
  };

  async function change(body, doneKey) {
    const b = state.open;
    try {
      await crmApi(`/erp/boms/${encodeURIComponent(b.id)}`, jsonRequest("PATCH", body));
      showToast(t(doneKey, { name: b.product?.name || "" }), "success");
      await load();
      openWindow(b.id);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.mf.failed")), "error");
    }
  }

  $("bmWinBody").addEventListener("click", (event) => {
    const b = state.open;
    if (!b) return;
    if (event.target.closest("[data-edit]")) {
      closeWindow();
      openForm(b);
    } else if (event.target.closest("[data-default]")) {
      change({ isDefault: true }, "erp.mf.bom.defaultDone");
    } else if (event.target.closest("[data-active]")) {
      const off = event.target.closest("[data-active]").dataset.active === "off";
      if (off && !window.confirm(t("erp.mf.bom.archiveAsk", { name: b.product?.name || "" }))) return;
      change({ active: !off }, off ? "erp.mf.bom.archived" : "erp.mf.bom.unarchived");
    }
  });

  // --- the page -------------------------------------------------------------------------------------
  for (const overlay of [$("bmModal"), $("bmWin")]) {
    const close = overlay.id === "bmModal" ? closeForm : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("bmTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("bmTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("bmQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  $("bmShow").addEventListener("change", () => load());
  $("bmMore").addEventListener("click", () => load({ more: true }));
  $("bmAdd").addEventListener("click", () => openForm());
  $("bmAdd").hidden = !may("create");

  crmI18n.ready.then(async () => {
    await load();
    if (params.get("id")) openWindow(params.get("id"));
    else if (params.get("new") && may("create")) {
      await openForm();
      if (params.get("productId")) {
        const [product] = await crmApi(`/erp/production/products?ids=${encodeURIComponent(params.get("productId"))}`).catch(() => []);
        if (product) setProduct(product);
      }
    }
  });
})();
