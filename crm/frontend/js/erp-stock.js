/**
 * erp-stock.js — agreem360 ERP → Stock (D157; docs/ERP.md): every product's stock (by godown), its
 * value at the weighted average cost and its state against the reorder level, with the company's
 * totals; a product's own window (where its stock is, batches and serial numbers, its history with
 * undo, its stock settings); stock entries (js/erp-entry.js); labels for the ticked products.
 * GET /erp/stock, GET/PATCH /erp/stock/:id, POST /erp/stock/moves/:id/undo.
 */
(function erpStock() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const state = { page: 1, items: [], godowns: [], selected: new Set(), item: null, timer: null };
  const askedGodown = new URLSearchParams(window.location.search).get("godown") || ""; // from Godowns
  const manager = isOrgManager();
  const member = getCurrentMember() || {};
  const canDelete = manager || (member.permissions || []).includes("inventory:delete");
  const canEdit = manager || member.role !== "viewer";

  const kpi = (label, value, sub = "", cls = "") => `<div class="stat-card ${cls}"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(String(value))}</div><div class="report-note">${escapeHtml(sub)}</div></div>`;

  function renderTotals(totals) {
    $("stockKpis").innerHTML = [
      kpi(t("erp.stock.value"), erpFmt.rupees(totals.valuePaise), totals.noCost ? t("erp.stock.noCost", { n: totals.noCost }) : t("erp.stock.valueSub")),
      kpi(t("erp.stock.kept"), totals.tracked.toLocaleString("en-IN"), t("erp.stock.keptSub")),
      kpi(t("erp.status.low"), totals.low.toLocaleString("en-IN"), t("erp.stock.lowSub"), totals.low ? "warning" : ""),
      kpi(t("products.stock.out"), totals.out.toLocaleString("en-IN"), t("erp.stock.outSub"), totals.out ? "danger" : ""),
      kpi(t("erp.stock.expiring"), totals.expiring30.toLocaleString("en-IN"), t("erp.stock.expiringSub"), totals.expiring30 ? "warning" : ""),
    ].join("");
  }

  function renderGodownFilter() {
    const current = $("stockGodown").value;
    $("stockGodown").innerHTML = `<option value="">${escapeHtml(t("erp.stock.allGodowns"))}</option>${state.godowns.filter((g) => g.active).map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join("")}`;
    $("stockGodown").value = current;
  }

  function rowHtml(p) {
    const byGodown = $("stockGodown").value;
    const quantity = byGodown ? p.godownQuantity : p.quantity;
    return `<tr data-product="${escapeHtml(p.id)}" tabindex="0">
      <td class="erp-tick"><input type="checkbox" data-pick="${escapeHtml(p.id)}" aria-label="${escapeHtml(t("erp.stock.pick", { name: p.name }))}"${state.selected.has(String(p.id)) ? " checked" : ""} /></td>
      <td><b>${escapeHtml(p.name)}</b>${p.sku || p.barcode ? `<small class="erp-sub">${escapeHtml([p.sku, p.barcode].filter(Boolean).join(" · "))}</small>` : ""}</td>
      <td class="num">${quantity == null ? "—" : `${escapeHtml(erpFmt.qty(quantity))} <small>${escapeHtml(p.unit)}</small>`}</td>
      <td class="num">${escapeHtml(erpFmt.rupees(p.avgCostPaise))}</td>
      <td class="num">${escapeHtml(erpFmt.rupees(p.valuePaise))}</td>
      <td class="num">${p.reorderLevel == null ? "—" : escapeHtml(erpFmt.qty(p.reorderLevel))}</td>
      <td>${erpFmt.statusBadge(p.status)}${p.tracking !== "none" ? ` <span class="badge badge-neutral">${escapeHtml(t(`erp.tracking.${p.tracking}`))}</span>` : ""}</td>
    </tr>`;
  }

  function renderList(more) {
    $("stockTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th class="erp-tick"><span class="sr-only">${escapeHtml(t("erp.stock.pickAll"))}</span></th><th>${escapeHtml(t("erp.col.product"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th class="num">${escapeHtml(t("erp.col.avgCost"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th><th class="num">${escapeHtml(t("erp.col.reorder"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
          <tbody>${state.items.map(rowHtml).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t($("stockQ").value || $("stockStatus").value !== "tracked" ? "erp.stock.noneFound" : "erp.stock.empty"))}</p>`;
    $("stockMore").hidden = !more;
    $("stockLabels").disabled = !state.selected.size;
    $("stockLabels").querySelector("span").textContent = state.selected.size ? t("erp.stock.labelsN", { n: state.selected.size }) : t("erp.stock.labels");
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const params = new URLSearchParams({ status: $("stockStatus").value, page: String(state.page), limit: String(LIMIT) });
    if ($("stockQ").value.trim()) params.set("q", $("stockQ").value.trim());
    if ($("stockGodown").value) params.set("godownId", $("stockGodown").value);
    else if (askedGodown && !state.godowns.length) params.set("godownId", askedGodown);
    try {
      const data = await crmApi(`/erp/stock?${params}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      state.godowns = data.godowns;
      renderTotals(data.totals);
      renderGodownFilter();
      if (askedGodown && !$("stockGodown").value && state.godowns.some((g) => String(g.id) === askedGodown)) $("stockGodown").value = askedGodown;
      renderList(data.pagination.hasNextPage);
    } catch (error) {
      $("stockTable").innerHTML = `<p class="erp-empty">${escapeHtml(error.status === 403 ? t(error.code === "APP_OFF" ? "erp.off.title" : "erp.stock.noAccess") : apiErrorMessage(error, t("erp.loadFailed")))}</p>`;
    }
  }

  // --- a product's window ---------------------------------------------------------------------------
  function balancesHtml(item) {
    if (!item.balances.length) return `<p class="erp-empty">${escapeHtml(t("erp.item.noStock"))}</p>`;
    const batches = item.product.tracking === "batch";
    return `<div class="report-table"><table>
      <thead><tr><th>${escapeHtml(t("erp.col.godown"))}</th>${batches ? `<th>${escapeHtml(t("erp.entry.batch"))}</th><th>${escapeHtml(t("erp.entry.expiry"))}</th>` : ""}<th class="num">${escapeHtml(t("erp.col.quantity"))}</th></tr></thead>
      <tbody>${item.balances.map((b) => `<tr><td>${escapeHtml(b.godown.name)}</td>${batches ? `<td>${escapeHtml(b.batchNo || "—")}</td><td>${escapeHtml(b.expiry ? erpFmt.day(b.expiry) : "—")}</td>` : ""}<td class="num">${escapeHtml(erpFmt.qty(b.quantity))} ${escapeHtml(item.product.unit)}</td></tr>`).join("")}</tbody>
    </table></div>`;
  }

  function historyHtml(item) {
    if (!item.moves.length) return `<p class="erp-empty">${escapeHtml(t("erp.item.noHistory"))}</p>`;
    return `<ul class="erp-history">${item.moves.map((m) => `<li class="${m.reversedBy ? "is-undone" : ""}">
      <span class="erp-history__qty ${m.quantity > 0 ? "is-in" : "is-out"}">${escapeHtml(erpFmt.signed(m.quantity))}</span>
      <div>
        <b>${escapeHtml(erpFmt.kind(m.kind))}</b>${m.reason ? ` · ${escapeHtml(erpFmt.reason(m.reason))}` : ""}${m.ref.number ? ` · ${escapeHtml(m.ref.number)}` : ""}
        <small>${escapeHtml([erpFmt.day(m.at), m.godown.name, m.batchNo && t("erp.item.batchShort", { batch: m.batchNo }), m.serials.length ? m.serials.join(", ") : "", erpFmt.rupees(m.valuePaise), m.byName, m.note].filter(Boolean).join(" · "))}</small>
        ${m.reversedBy ? `<small class="erp-undone">${escapeHtml(t("erp.item.undone"))}</small>` : ""}
      </div>
      ${canDelete && erpFmt.canUndo(m) ? `<button type="button" class="btn btn-outline btn-sm" data-undo="${escapeHtml(m.id)}">${escapeHtml(t("erp.item.undo"))}</button>` : ""}
    </li>`).join("")}</ul>`;
  }

  function settingsHtml(item) {
    const p = item.product;
    const units = [...(p.units || []), ...Array(Math.max(0, 2 - (p.units || []).length)).fill({ name: "", factor: "" })];
    const locked = (p.quantity || 0) > 0;
    return `<form id="itemSettings" class="erp-settings" novalidate>
      <div class="field-row">
        <div class="field"><label for="isBuy">${escapeHtml(t("erp.item.buyRate", { unit: p.unit }))}</label><input id="isBuy" type="number" min="0" step="0.01" inputmode="decimal" value="${p.purchasePricePaise == null ? "" : p.purchasePricePaise / 100}" /></div>
        <div class="field"><label for="isBarcode">${escapeHtml(t("erp.item.barcode"))}</label><input id="isBarcode" type="text" maxlength="48" autocomplete="off" value="${escapeHtml(p.barcode)}" /></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="isReorder">${escapeHtml(t("erp.item.reorderLevel", { unit: p.unit }))}</label><input id="isReorder" type="number" min="0" step="any" inputmode="decimal" value="${p.reorderLevel ?? ""}" /></div>
        <div class="field"><label for="isReorderQty">${escapeHtml(t("erp.item.reorderQty", { unit: p.unit }))}</label><input id="isReorderQty" type="number" min="0" step="any" inputmode="decimal" value="${p.reorderQty ?? ""}" /></div>
      </div>
      <div class="field">
        <label for="isTracking">${escapeHtml(t("erp.item.tracking"))}</label>
        <select id="isTracking"${locked ? " disabled" : ""}>${["none", "batch", "serial"].map((k) => `<option value="${k}"${p.tracking === k ? " selected" : ""}>${escapeHtml(t(`erp.tracking.${k}.long`))}</option>`).join("")}</select>
        ${locked ? `<small class="settings-hint">${escapeHtml(t("erp.item.trackingLocked"))}</small>` : ""}
      </div>
      <fieldset class="erp-units">
        <legend>${escapeHtml(t("erp.item.units", { unit: p.unit }))}</legend>
        ${units.map((u, i) => `<div class="field-row">
          <div class="field"><label for="isUnitName${i}">${escapeHtml(t("erp.item.unitName"))}</label><input id="isUnitName${i}" data-unit-name type="text" maxlength="20" value="${escapeHtml(u.name)}" placeholder="${escapeHtml(t("erp.item.unitNamePh"))}" /></div>
          <div class="field"><label for="isUnitFactor${i}">${escapeHtml(t("erp.item.unitFactor", { unit: p.unit }))}</label><input id="isUnitFactor${i}" data-unit-factor type="number" min="0" step="any" value="${u.factor}" /></div>
        </div>`).join("")}
      </fieldset>
      <p class="form-error" id="isError" hidden></p>
      ${canEdit ? `<button type="submit" class="btn btn-primary">${escapeHtml(t("common.save"))}</button>` : ""}
    </form>`;
  }

  function renderItem() {
    const item = state.item;
    const p = item.product;
    $("itemTitle").textContent = p.name;
    $("itemFacts").innerHTML = `${erpFmt.statusBadge(p.status)} <span>${escapeHtml(t("erp.item.facts", { qty: erpFmt.qty(p.quantity || 0), unit: p.unit, value: erpFmt.rupees(p.valuePaise), cost: erpFmt.rupees(p.avgCostPaise) }))}</span>`;
    $("itemStock").innerHTML = balancesHtml(item) + (p.tracking === "serial"
      ? `<p class="settings-hint">${escapeHtml(t("erp.item.serials", { n: item.serials.count }))} ${escapeHtml(item.serials.items.map((s) => s.serial).join(", "))}</p>` : "");
    $("itemHistory").innerHTML = historyHtml(item);
    $("itemSettingsBox").innerHTML = settingsHtml(item);
    $("itemSettings").addEventListener("submit", saveSettings);
  }

  async function openItem(id) {
    try {
      state.item = await crmApi(`/erp/stock/${encodeURIComponent(id)}`);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
      return;
    }
    renderItem();
    $("itemModal").classList.add("open");
    $("itemClose").focus();
  }
  const closeItem = () => $("itemModal").classList.remove("open");

  async function saveSettings(event) {
    event.preventDefault();
    const num = (id) => ($(id).value === "" ? null : Number($(id).value));
    const units = [...document.querySelectorAll("#itemSettings [data-unit-name]")].map((input, i) => ({ name: input.value.trim(), factor: Number(document.querySelectorAll("#itemSettings [data-unit-factor]")[i].value) }))
      .filter((u) => u.name && u.factor > 0);
    const body = {
      purchasePricePaise: $("isBuy").value === "" ? null : Math.round(Number($("isBuy").value) * 100),
      reorderLevel: num("isReorder"), reorderQty: num("isReorderQty"), barcode: $("isBarcode").value.trim(), units,
      ...(!$("isTracking").disabled && { tracking: $("isTracking").value }),
    };
    try {
      state.item = await crmApi(`/erp/stock/${encodeURIComponent(state.item.product.id)}`, jsonRequest("PATCH", body));
      renderItem();
      showToast(t("erp.item.saved"), "success");
      load();
    } catch (error) {
      $("isError").hidden = false;
      $("isError").textContent = apiErrorMessage(error, t("erp.item.saveFailed"));
    }
  }

  async function undo(button) {
    if (!window.confirm(t("erp.item.undoConfirm"))) return;
    button.disabled = true;
    try {
      await crmApi(`/erp/stock/moves/${encodeURIComponent(button.dataset.undo)}/undo`, { method: "POST" });
      showToast(t("erp.item.undoneToast"), "success");
      await openItem(state.item.product.id);
      load();
    } catch (error) {
      button.disabled = false;
      showToast(apiErrorMessage(error, t("erp.item.undoFailed")), "error");
    }
  }

  // --- wiring ---------------------------------------------------------------------------------------
  const refresh = () => {
    load();
    if ($("itemModal").classList.contains("open") && state.item) openItem(state.item.product.id);
  };
  $("stockQ").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => load(), 300);
  });
  $("stockStatus").addEventListener("change", () => load());
  $("stockGodown").addEventListener("change", () => load());
  $("stockMore").addEventListener("click", () => load({ more: true }));
  $("stockEntry").addEventListener("click", () => erpEntry.open({ type: "in", godownId: $("stockGodown").value || null, onDone: refresh }));
  $("stockLabels").addEventListener("click", () => {
    window.location.href = `erp-labels.html?ids=${[...state.selected].join(",")}`;
  });
  $("stockTable").addEventListener("change", (event) => {
    const box = event.target.closest("[data-pick]");
    if (!box) return;
    if (box.checked) state.selected.add(box.dataset.pick);
    else state.selected.delete(box.dataset.pick);
    renderList(!$("stockMore").hidden);
  });
  $("stockTable").addEventListener("click", (event) => {
    if (event.target.closest("[data-pick], .erp-tick")) return;
    const row = event.target.closest("tr[data-product]");
    if (row) openItem(row.dataset.product);
  });
  $("stockTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("tr[data-product]");
    if (row && event.key === "Enter") openItem(row.dataset.product);
  });
  $("itemClose").addEventListener("click", closeItem);
  $("itemModal").addEventListener("click", (event) => {
    if (event.target === $("itemModal")) closeItem();
    const action = event.target.closest("[data-item-entry]");
    if (action) erpEntry.open({ type: action.dataset.itemEntry, productId: state.item.product.id, onDone: refresh });
    const undoButton = event.target.closest("[data-undo]");
    if (undoButton) undo(undoButton);
  });
  $("itemModal").addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeItem();
  });
  if (!canEdit) document.querySelectorAll("[data-item-entry], #stockEntry").forEach((el) => { el.hidden = true; });

  load();
  const asked = new URLSearchParams(window.location.search).get("product"); // the low-stock bell's link
  if (asked) openItem(asked);
})();
