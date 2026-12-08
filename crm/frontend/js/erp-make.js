/**
 * erp-make.js — agreem360 ERP's manufacturing pages, shared (D162; docs/ERP.md section 8):
 * erpMake — the godowns, a product picker (with the stock, cost and bills of materials of each),
 * status badges, the cost of making (materials, less scrap, plus other costs; per unit), and the
 * rows of other costs (labour, power, job work …) on a bill of materials or a production order.
 * GET /erp/production/context, /erp/production/products.
 */
const erpMake = (() => {
  const { money, toPaise, inputRupees } = erpBuy;
  const STATUS = { planned: "badge-neutral", in_progress: "badge-warning", completed: "badge-success", cancelled: "badge-danger" };
  let contextPromise = null;

  const statusBadge = (status) => `<span class="badge ${STATUS[status] || "badge-neutral"}">${escapeHtml(t(`erp.mf.status.${status}`))}</span>`;
  const qtyUnit = (quantity, unit) => `${erpFmt.qty(quantity)} ${unit || ""}`.trim();
  // What this member may do with manufacturing (owners and admins all of it; delete needs its grant).
  const may = (action) => erpBuy.may(action, "manufacturing");

  function context() {
    if (!contextPromise) contextPromise = crmApi("/erp/production/context").catch((error) => { contextPromise = null; throw error; });
    return contextPromise;
  }

  // A list page could not load: no ERP, no Manufacturing module, or a plain error.
  function blockedText(error) {
    if (error.status === 403) return t(error.code === "APP_OFF" ? "erp.off.title" : "erp.mf.noAccess");
    return apiErrorMessage(error, t("erp.loadFailed"));
  }

  const bomsText = (n) => (n ? t(n === 1 ? "erp.mf.bomsOne" : "erp.mf.bomsMany", { n }) : t("erp.mf.noBomShort"));

  // Products (name, SKU or barcode), with their stock, cost and bills of materials. keep: leave the name in the box.
  function productPicker(input, list, onPick, { keep = false } = {}) {
    erpBuy.suggest(input, list, {
      search: async (q) => (await crmApi(`/erp/production/products?limit=8&q=${encodeURIComponent(q)}`)).map((p) => ({
        id: p.id,
        product: p,
        html: `<b>${escapeHtml(p.name)}</b> <small>${escapeHtml([p.sku, p.quantity != null ? t("erp.mf.inStockShort", { qty: qtyUnit(p.quantity, p.unit) }) : p.unit, bomsText(p.boms)].filter(Boolean).join(" · "))}</small>`,
      })),
      pick: (id, item) => {
        input.value = keep ? item.product.name : "";
        onPick(item.product);
      },
    });
  }

  // The cost of making: materials, less the scrap, plus other costs — for a quantity, and per unit.
  function costHtml(cost, { quantity, unit, cls = "" } = {}) {
    const row = (label, value, extra = "") => `<div class="buy-totals__row ${extra}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`;
    return `<div class="buy-totals mf-cost ${cls}">
      ${row(t("erp.mf.cost.materials"), money(cost.materialPaise))}
      ${cost.scrapPaise ? row(t("erp.mf.cost.scrap"), money(-cost.scrapPaise)) : ""}
      ${cost.otherPaise ? row(t("erp.mf.cost.other"), money(cost.otherPaise)) : ""}
      ${row(t("erp.mf.cost.total", { qty: qtyUnit(quantity, unit) }), money(cost.totalPaise), "is-total")}
      ${Number(quantity) !== 1 ? row(t("erp.mf.cost.perUnit"), money(cost.unitCostPaise), "is-total mf-cost__unit") : ""}
    </div>`;
  }

  // Rows of other costs (a name and an amount) with a button to add one.
  function costsEditor(root, costs = [], onChange = () => {}) {
    const rowHtml = (c = {}) => `<div class="mf-cost-row">
      <input type="text" data-cost-name maxlength="60" value="${escapeHtml(c.name || "")}" placeholder="${escapeHtml(t("erp.mf.costNamePh"))}" aria-label="${escapeHtml(t("erp.mf.costName"))}" />
      <input type="text" data-cost-amount inputmode="decimal" value="${escapeHtml(c.amountPaise != null ? inputRupees(c.amountPaise) : "")}" placeholder="0.00" aria-label="${escapeHtml(t("erp.mf.costAmount"))}" />
      <button type="button" class="icon-btn" data-cost-remove aria-label="${escapeHtml(t("erp.buy.remove"))}"><i class="fa-solid fa-xmark"></i></button>
    </div>`;
    root.innerHTML = `<div class="mf-cost-rows" data-cost-rows>${costs.map(rowHtml).join("")}</div>
      <button type="button" class="btn btn-outline btn-sm" data-cost-add><i class="fa-solid fa-plus"></i> ${escapeHtml(t("erp.mf.costAdd"))}</button>`;
    const rows = root.querySelector("[data-cost-rows]");
    root.querySelector("[data-cost-add]").addEventListener("click", () => {
      rows.insertAdjacentHTML("beforeend", rowHtml());
      rows.lastElementChild.querySelector("input").focus();
    });
    rows.addEventListener("click", (event) => {
      const button = event.target.closest("[data-cost-remove]");
      if (!button) return;
      button.closest(".mf-cost-row").remove();
      onChange();
    });
    rows.addEventListener("input", onChange);
    const all = () => [...rows.querySelectorAll(".mf-cost-row")].map((row) => {
      const raw = row.querySelector("[data-cost-amount]").value.trim();
      return { name: row.querySelector("[data-cost-name]").value.trim(), raw, amountPaise: toPaise(raw) };
    });
    return {
      payload: () => all().filter((c) => c.name).map((c) => ({ name: c.name, amountPaise: Math.max(c.amountPaise ?? 0, 0) })),
      // An amount without a name, or an amount that is not a number.
      problem: () => (all().some((c) => (!c.name && c.raw) || (c.raw && (c.amountPaise == null || c.amountPaise < 0))) ? "erp.mf.costBad" : ""),
      totalPaise: () => all().filter((c) => c.name).reduce((sum, c) => sum + Math.max(c.amountPaise ?? 0, 0), 0),
    };
  }

  return { money, statusBadge, qtyUnit, may, context, blockedText, bomsText, productPicker, costHtml, costsEditor };
})();
