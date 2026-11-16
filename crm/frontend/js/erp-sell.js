/**
 * erp-sell.js — agreem360 ERP's sales pages, shared (D159; docs/ERP.md section 6):
 * erpSell — what the forms need (godowns, price lists, the company), a customer picker, and the
 * lines of a sale or a delivery challan: products scanned or searched, at the customer's (or the
 * chosen) price list, in any of their units; rates may include GST (a shop's MRP); the totals as
 * the server works them out. GET /erp/sales/context, /erp/sales/products, /erp/sales/customers.
 */
const erpSell = (() => {
  let contextPromise = null;
  const { money, opt, toPaise, inputRupees } = erpBuy;

  function context() {
    if (!contextPromise) contextPromise = crmApi("/erp/sales/context").catch((error) => { contextPromise = null; throw error; });
    return contextPromise;
  }
  const listOptions = (lists, selected = "", { none = false } = {}) => `${none ? `<option value="">${escapeHtml(t("erp.sell.listNone"))}</option>` : ""}${lists.map((l) => opt(l.id, l.isDefault ? t("erp.sell.listDefault", { name: l.name }) : l.name, String(l.id) === String(selected))).join("")}`;

  // The company's customers (CRM contacts), with their price list.
  function customerPicker(input, list, onPick) {
    erpBuy.suggest(input, list, {
      search: async (q) => (await crmApi(`/erp/sales/customers?limit=8&q=${encodeURIComponent(q)}`)).map((c) => ({
        id: c.id, customer: c, html: `<b>${escapeHtml(c.company || c.name)}</b> <small>${escapeHtml([c.company ? c.name : "", c.phone, c.city, c.priceListName && t("erp.sell.onList", { name: c.priceListName })].filter(Boolean).join(" · "))}</small>`,
      })),
      pick: (id, item) => {
        input.value = item.customer.company || item.customer.name;
        onPick(item.customer);
      },
    });
  }

  const exOf = (incl, gst) => Math.round((incl * 100) / (100 + (Number(gst) || 0))); // as the server
  const inclOf = (ex, gst) => Math.round((ex * (100 + (Number(gst) || 0))) / 100);

  // mode: "counter" (rate, discount, the total with GST) or "challan" (goods at their value).
  // listId(): the price list for new lines; inclusive(): rates are typed with GST in them.
  function lineEditor(root, { mode, listId = () => "", inclusive = () => false, onChange = () => {} }) {
    const counter = mode === "counter";
    const state = { lines: [], key: 0 };
    const factorOf = (p, unit) => (!unit || unit === p.unit ? 1 : (p.units || []).find((u) => u.name === unit)?.factor || 1);
    // A line's rate in paise per its unit, before GST (from what is in its box).
    const exRate = (line) => {
      const typed = toPaise(line.price) ?? 0;
      return inclusive() ? exOf(typed, line.product.gstRatePct) : typed;
    };
    const shownRate = (ratePaise, product) => inputRupees(inclusive() ? inclOf(ratePaise, product.gstRatePct) : ratePaise);

    root.innerHTML = `
      <div class="ee-product buy-pick sell-pick">
        <input type="search" autocomplete="off" data-pick placeholder="${escapeHtml(t("erp.sell.scan"))}" aria-label="${escapeHtml(t("erp.sell.scan"))}" />
        <ul class="ee-suggest" data-suggestions role="listbox" hidden></ul>
      </div>
      <div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.buy.col.item"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th>${escapeHtml(t("erp.entry.unit"))}</th>
          <th class="num">${escapeHtml(t(counter ? "erp.sell.col.rate" : "erp.sell.col.value"))}</th>${counter ? `<th class="num">${escapeHtml(t("erp.buy.col.disc"))}</th>` : ""}
          <th class="num">${escapeHtml(t("erp.buy.col.amount"))}</th><th><span class="sr-only">${escapeHtml(t("erp.buy.remove"))}</span></th></tr></thead>
        <tbody data-lines></tbody>
      </table></div>
      <p class="erp-empty buy-lines__none" data-none>${escapeHtml(t("erp.sell.noLines"))}</p>
      ${counter ? '<div class="buy-totals sell-totals" data-totals></div>' : ""}`;
    const body = root.querySelector("[data-lines]");

    function rowHtml(line) {
      const p = line.product;
      const units = [p.unit, ...(p.units || []).map((u) => u.name)];
      const tracked = p.tracking && p.tracking !== "none";
      return `<tr class="buy-line" data-key="${line.key}">
        <td class="buy-item"><b>${escapeHtml(p.name)}</b><small class="erp-sub">${escapeHtml([p.sku, t("erp.sell.gstRate", { pct: p.gstRatePct }), p.quantity == null ? "" : t("erp.entry.inStock", { qty: erpFmt.qty(p.quantity), unit: p.unit })].filter(Boolean).join(" · "))}</small>
          ${tracked ? `<input type="text" data-f="${p.tracking === "serial" ? "serials" : "batchNo"}" class="sell-track" value="${escapeHtml(p.tracking === "serial" ? line.serials || "" : line.batchNo || "")}" placeholder="${escapeHtml(t(p.tracking === "serial" ? "erp.sell.serialsPh" : "erp.sell.batchPh"))}" aria-label="${escapeHtml(t(p.tracking === "serial" ? "erp.buy.serials" : "erp.entry.batch"))}" />` : ""}</td>
        <td class="num" data-label="${escapeHtml(t("erp.col.quantity"))}"><input type="number" data-f="quantity" min="0" step="any" inputmode="decimal" value="${escapeHtml(line.quantity)}" aria-label="${escapeHtml(t("erp.col.quantity"))}" /></td>
        <td data-label="${escapeHtml(t("erp.entry.unit"))}">${units.length > 1 ? `<select data-f="unit" aria-label="${escapeHtml(t("erp.entry.unit"))}">${units.map((u) => opt(u, u, u === line.unit)).join("")}</select>` : `<span class="buy-unit">${escapeHtml(line.unit)}</span>`}</td>
        <td class="num" data-label="${escapeHtml(t(counter ? "erp.sell.col.rate" : "erp.sell.col.value"))}"><input type="number" data-f="price" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(line.price)}" aria-label="${escapeHtml(t(counter ? "erp.sell.col.rate" : "erp.sell.col.value"))}" /></td>
        ${counter ? `<td class="num" data-label="${escapeHtml(t("erp.buy.col.disc"))}"><input type="number" data-f="discount" min="0" max="100" step="0.01" inputmode="decimal" value="${escapeHtml(line.discount || "")}" aria-label="${escapeHtml(t("erp.buy.col.disc"))}" /></td>` : ""}
        <td class="num buy-amount" data-amount data-label="${escapeHtml(t("erp.buy.col.amount"))}"></td>
        <td class="buy-remove"><button type="button" class="icon-btn" data-remove aria-label="${escapeHtml(t("erp.buy.remove"))}"><i class="fa-solid fa-xmark"></i></button></td>
      </tr>`;
    }

    // The totals as the server works them out: the rate before GST, the discount, GST, the round off.
    function totals() {
      const priced = state.lines.map((l) => ({ quantity: l.quantity, price: inputRupees(exRate(l)), discount: counter ? l.discount : "", gst: String(l.product.gstRatePct || 0) }));
      return erpBuy.totalsOf(priced, false, { roundOff: true });
    }
    function refresh() {
      const sums = totals();
      state.lines.forEach((line, index) => {
        const cell = body.querySelector(`tr.buy-line[data-key="${line.key}"] [data-amount]`);
        if (cell) cell.textContent = money(counter ? sums.priced[index].total : sums.priced[index].taxable);
      });
      const box = root.querySelector("[data-totals]");
      if (box) box.innerHTML = state.lines.length ? erpBuy.totalsHtml(sums, false) : "";
      root.querySelector("[data-none]").hidden = state.lines.length > 0;
      root.querySelector(".buy-lines").hidden = !state.lines.length;
      onChange(sums);
      return sums;
    }
    function render() {
      body.innerHTML = state.lines.map(rowHtml).join("");
      refresh();
    }

    function add(product) {
      const same = state.lines.find((l) => String(l.product.id) === String(product.id) && l.unit === product.unit);
      if (same && product.tracking !== "serial") {
        same.quantity = String(Math.round((Number(same.quantity || 0) + 1) * 1000) / 1000);
        render();
        return;
      }
      state.key += 1;
      state.lines.push({ key: state.key, product, unit: product.unit, quantity: "1", price: shownRate(product.ratePaise, product), discount: "", batchNo: "", serials: "" });
      render();
    }
    const lineOf = (key) => state.lines.find((l) => String(l.key) === String(key));
    body.addEventListener("input", (event) => {
      const field = event.target.dataset.f;
      const line = field && lineOf(event.target.closest("tr").dataset.key);
      if (!line || field === "unit") return;
      line[field] = event.target.value;
      refresh();
    });
    body.addEventListener("change", (event) => {
      if (event.target.dataset.f !== "unit") return;
      const line = lineOf(event.target.closest("tr").dataset.key);
      // The rate follows the unit (a box of 10 costs 10 pieces).
      const old = factorOf(line.product, line.unit);
      line.unit = event.target.value;
      const typed = toPaise(line.price);
      if (typed != null) line.price = inputRupees(Math.round((typed / old) * factorOf(line.product, line.unit)));
      render();
    });
    body.addEventListener("click", (event) => {
      if (!event.target.closest("[data-remove]")) return;
      const key = event.target.closest("tr").dataset.key;
      state.lines = state.lines.filter((l) => String(l.key) !== String(key));
      render();
    });
    const pickInput = root.querySelector("[data-pick]");
    const productsUrl = (query) => `/erp/sales/products?${query}${listId() ? `&priceListId=${encodeURIComponent(listId())}` : ""}`;
    erpBuy.suggest(pickInput, root.querySelector("[data-suggestions]"), {
      search: async (q) => (await crmApi(productsUrl(`limit=8&q=${encodeURIComponent(q)}`))).map((p) => ({
        id: p.id, product: p, html: `<b>${escapeHtml(p.name)}</b> <small>${escapeHtml([p.sku, money(p.ratePaise), p.quantity == null ? "" : `${erpFmt.qty(p.quantity)} ${p.unit}`].filter(Boolean).join(" · "))}</small>`,
      })),
      pick: (id, item) => {
        pickInput.value = "";
        add(item.product);
        pickInput.focus();
      },
      enter: async (code) => {
        const [product] = await crmApi(productsUrl(`code=${encodeURIComponent(code)}`)).catch(() => []);
        if (!product) return false;
        pickInput.value = "";
        add(product);
        return true;
      },
    });

    // The rates of every line again (another price list, or rates with or without GST).
    async function reprice({ fromList = false } = {}) {
      if (fromList && state.lines.length) {
        const ids = [...new Set(state.lines.map((l) => l.product.id))].join(",");
        const fresh = new Map((await crmApi(productsUrl(`ids=${ids}`)).catch(() => [])).map((p) => [String(p.id), p]));
        for (const line of state.lines) {
          const p = fresh.get(String(line.product.id));
          if (p) line.product = { ...line.product, ratePaise: p.ratePaise };
          line.price = shownRate(Math.round(line.product.ratePaise * factorOf(line.product, line.unit)), line.product);
        }
      }
      render();
    }
    // Rates typed with GST (or without): the same money, shown the other way.
    function switchInclusive(nowInclusive) {
      for (const line of state.lines) {
        const typed = toPaise(line.price) ?? 0;
        line.price = inputRupees(nowInclusive ? inclOf(typed, line.product.gstRatePct) : exOf(typed, line.product.gstRatePct));
      }
      render();
    }

    function payload() {
      return state.lines.filter((l) => Number(l.quantity) > 0).map((l) => {
        const serials = String(l.serials || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
        return {
          productId: l.product.id, quantity: Number(l.quantity), unit: l.unit, ...(toPaise(l.price) != null && { unitPricePaise: Math.max(toPaise(l.price), 0) }),
          ...(counter && Number(l.discount) > 0 && { discountPct: Number(l.discount) }), ...(l.batchNo && { batchNo: l.batchNo.trim() }), ...(serials.length && { serials }),
        };
      });
    }
    function clear() {
      state.lines = [];
      render();
      pickInput.value = "";
    }

    render();
    return { add, payload, totals: refresh, reprice, switchInclusive, clear, count: () => state.lines.length, focus: () => pickInput.focus() };
  }

  return { context, listOptions, customerPicker, lineEditor, exOf, inclOf };
})();
