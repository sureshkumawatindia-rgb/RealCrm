/**
 * erp-doc.js — agreem360 ERP's purchase pages, shared (D158; docs/ERP.md section 5):
 * erpBuy — money (₹ in a box ↔ paise), dates, status badges, what the forms need from the server
 * (godowns, the company's GST state), a supplier picker, and the lines of a purchase document:
 * products searched or scanned (or a line of its own, as freight), their units, rate, discount and
 * GST, with the totals worked out as the server works them out (CGST + SGST, or IGST).
 * GET /erp/purchase/context, /erp/purchase/products, /erp/suppliers.
 */
const erpBuy = (() => {
  const RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];
  const STATUS = {
    po: { open: "badge-neutral", sent: "badge-info", partly_received: "badge-warning", received: "badge-success", closed: "badge-neutral", cancelled: "badge-danger" },
    grn: { received: "badge-success", cancelled: "badge-danger" },
    bill: { unpaid: "badge-warning", partly_paid: "badge-info", paid: "badge-success", cancelled: "badge-danger" },
    debit_note: { unpaid: "badge-info", partly_paid: "badge-info", paid: "badge-success", cancelled: "badge-danger" },
    payment: { done: "badge-success", cancelled: "badge-danger" },
  };
  let contextPromise = null;

  // ₹ typed in a box → paise (null when it is not a number).
  const toPaise = (value) => {
    const text = String(value ?? "").replace(/[₹,\s]/g, "");
    if (text === "") return null;
    const n = Number(text);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  };
  const inputRupees = (paise) => (paise == null ? "" : String(Math.round(paise) / 100));
  const money = (paise) => `${Number(paise) < 0 ? "−" : ""}₹${(Math.abs(Math.round(Number(paise || 0))) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const badge = (kind, status) => `<span class="badge ${STATUS[kind]?.[status] || "badge-neutral"}">${escapeHtml(t(`erp.buy.status.${kind}.${status}`))}</span>`;
  const opt = (value, label, selected = false) => `<option value="${escapeHtml(value)}"${selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
  const member = getCurrentMember() || {};
  // What this member may do on a page of a module (owners and admins all of it; delete needs its grant).
  const may = (action, module = "purchase") => isOrgManager() || (action === "view" ? true : action === "delete" ? (member.permissions || []).includes(`${module}:delete`) : member.role !== "viewer");
  const params = new URLSearchParams(window.location.search);

  // The godowns, the company's state for GST, and whether totals are rounded to the rupee.
  function context() {
    if (!contextPromise) contextPromise = crmApi("/erp/purchase/context").catch((error) => { contextPromise = null; throw error; });
    return contextPromise;
  }
  const godownOptions = (godowns, selected = "") => godowns.map((g) => opt(g.id, g.isDefault ? t("erp.buy.godownDefault", { name: g.name }) : g.name, String(g.id) === String(selected))).join("");

  // Another state than the company's: IGST; the same (or not known): CGST + SGST.
  const interStateFor = (ctx, supplier) => Boolean(ctx?.company?.stateCode && supplier?.stateCode && ctx.company.stateCode !== supplier.stateCode);

  // A list page could not load: no ERP, no Purchase module, or a plain error.
  function blockedText(error) {
    if (error.status === 403) return t(error.code === "APP_OFF" ? "erp.off.title" : "erp.buy.noAccess");
    return apiErrorMessage(error, t("erp.loadFailed"));
  }

  // --- money math, as utils/gst.js on the server ----------------------------------------------------
  const roundDiv = (n, d) => Math.floor((2 * n + d) / (2 * d));
  function priceLine(line, interState) {
    const qtyMilli = Math.max(Math.round((Number(line.quantity) || 0) * 1000), 0);
    const unitPaise = Math.max(toPaise(line.price) || 0, 0);
    const subtotal = roundDiv(qtyMilli * unitPaise, 1000);
    const pct = Math.min(Math.max(Number(line.discount) || 0, 0), 100);
    const discount = Math.min(roundDiv(subtotal * Math.round(pct * 100), 10000), subtotal);
    const taxable = subtotal - discount;
    const bp = Math.round(Math.min(Math.max(Number(line.gst) || 0, 0), 100) * 100);
    const igst = interState ? roundDiv(taxable * bp, 10000) : 0;
    const half = interState ? 0 : roundDiv(taxable * bp, 20000);
    return { subtotal, discount, taxable, cgst: half, sgst: half, igst, tax: igst + 2 * half, total: taxable + igst + 2 * half };
  }
  function totalsOf(lines, interState, { roundOff = true, roundOffPaise = null, reverseCharge = false } = {}) {
    const priced = lines.map((line) => priceLine(line, interState));
    const sum = (field) => priced.reduce((s, p) => s + p[field], 0);
    const exact = sum("total");
    const round = Number.isInteger(roundOffPaise) ? roundOffPaise : reverseCharge ? 0 : roundOff ? roundDiv(exact, 100) * 100 - exact : 0;
    const grand = exact + round;
    return {
      subtotal: sum("subtotal"), discount: sum("discount"), taxable: sum("taxable"), cgst: sum("cgst"), sgst: sum("sgst"), igst: sum("igst"), tax: sum("tax"),
      roundOff: round, grand, payable: reverseCharge ? sum("taxable") + round : grand, priced,
    };
  }

  function totalsHtml(totals, interState, { reverseCharge = false } = {}) {
    const row = (label, value, cls = "") => `<div class="buy-totals__row ${cls}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`;
    return [
      totals.discount ? row(t("erp.buy.discount"), `− ${money(totals.discount)}`) : "",
      row(t("erp.buy.taxable"), money(totals.taxable)),
      interState ? row(t("erp.buy.igst"), money(totals.igst)) : `${row(t("erp.buy.cgst"), money(totals.cgst))}${row(t("erp.buy.sgst"), money(totals.sgst))}`,
      totals.roundOff ? row(t("erp.buy.roundOff"), `${totals.roundOff > 0 ? "+" : "−"} ${money(Math.abs(totals.roundOff))}`) : "",
      row(t("erp.buy.total"), money(totals.grand), "is-total"),
      reverseCharge ? row(t("erp.buy.payableRcm"), money(totals.payable), "is-total") : "",
    ].join("");
  }

  // --- pickers -------------------------------------------------------------------------------------------
  // A search box that suggests as it is typed. search(q) → [{ id, html }]; pick(id); enter(q): a scanned code.
  function suggest(input, list, { search, pick, enter }) {
    let timer = null;
    let found = [];
    const close = () => {
      list.hidden = true;
    };
    async function run() {
      const q = input.value.trim();
      if (!q) {
        close();
        return;
      }
      try {
        found = await search(q);
      } catch {
        found = [];
      }
      list.innerHTML = found.length
        ? found.map((item) => `<li role="option"><button type="button" data-suggest="${escapeHtml(item.id)}">${item.html}</button></li>`).join("")
        : `<li class="ee-none">${escapeHtml(t("erp.entry.noMatch"))}</li>`;
      list.hidden = false;
    }
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(run, 250);
    });
    input.addEventListener("keydown", async (event) => {
      if (event.key === "Escape") close();
      if (event.key !== "Enter") return;
      event.preventDefault();
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) return;
      if (enter && await enter(q)) {
        close();
        return;
      }
      if (!found.length) await run();
      if (found[0]) {
        close();
        pick(found[0].id, found[0]);
      }
    });
    list.addEventListener("click", (event) => {
      const button = event.target.closest("[data-suggest]");
      if (!button) return;
      close();
      pick(button.dataset.suggest, found.find((item) => String(item.id) === button.dataset.suggest));
    });
    input.addEventListener("blur", () => setTimeout(close, 200));
  }

  // The company's suppliers (active ones), by name, person, phone, GSTIN or city.
  function supplierPicker(input, list, onPick) {
    suggest(input, list, {
      search: async (q) => (await crmApi(`/erp/suppliers?status=active&limit=8&q=${encodeURIComponent(q)}`)).items.map((s) => ({
        id: s.id, supplier: s, html: `<b>${escapeHtml(s.name)}</b> <small>${escapeHtml([s.city, s.gstin, s.duePaise ? t("erp.buy.owe", { amount: money(s.duePaise) }) : ""].filter(Boolean).join(" · "))}</small>`,
      })),
      pick: (id, item) => {
        input.value = item.supplier.name;
        onPick(item.supplier);
      },
    });
  }

  // --- the lines of a document ------------------------------------------------------------------------------
  // mode: "po" | "bill" | "note" (rate, discount, GST) or "grn" (goods only: rate before GST).
  // stock(line): the line needs its batch / expiry / serial numbers (goods coming in or going back).
  function lineEditor(root, { mode, interState = () => false, roundOff = () => true, extra = () => ({}), stock = () => false, onChange = () => {} }) {
    const goodsOnly = mode === "grn";
    const state = { lines: [], key: 0 };
    const factorOf = (product, unit) => (!product || !unit || unit === product.unit ? 1 : (product.units || []).find((u) => u.name === unit)?.factor || 1);
    const usualRate = (product, unit) => (product?.purchasePricePaise == null ? "" : inputRupees(Math.round(product.purchasePricePaise * factorOf(product, unit))));

    root.innerHTML = `
      <div class="report-table buy-lines"><table>
        <thead><tr>
          <th>${escapeHtml(t("erp.buy.col.item"))}</th>${goodsOnly ? "" : `<th class="buy-hsn">${escapeHtml(t("erp.buy.col.hsn"))}</th>`}
          <th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th>${escapeHtml(t("erp.entry.unit"))}</th><th class="num">${escapeHtml(t("erp.buy.col.rate"))}</th>
          ${goodsOnly ? "" : `<th class="num">${escapeHtml(t("erp.buy.col.disc"))}</th><th class="num">${escapeHtml(t("erp.buy.col.gst"))}</th>`}
          <th class="num">${escapeHtml(t("erp.buy.col.amount"))}</th><th><span class="sr-only">${escapeHtml(t("erp.buy.remove"))}</span></th>
        </tr></thead>
        <tbody data-lines></tbody>
      </table></div>
      <p class="erp-empty buy-lines__none" data-none>${escapeHtml(t("erp.buy.noLines"))}</p>
      <div class="buy-lines__add">
        <div class="ee-product buy-pick">
          <input type="search" autocomplete="off" data-pick placeholder="${escapeHtml(t("erp.buy.addProduct"))}" aria-label="${escapeHtml(t("erp.buy.addProduct"))}" />
          <ul class="ee-suggest" data-suggestions role="listbox" hidden></ul>
        </div>
        ${goodsOnly ? "" : `<button type="button" class="btn btn-outline btn-sm" data-free><i class="fa-solid fa-plus"></i> ${escapeHtml(t("erp.buy.addFree"))}</button>`}
      </div>
      ${goodsOnly ? "" : '<div class="buy-totals" data-totals></div>'}`;
    const body = root.querySelector("[data-lines]");

    function unitCell(line) {
      if (!line.product) return `<input type="text" data-f="unit" maxlength="20" value="${escapeHtml(line.unit)}" aria-label="${escapeHtml(t("erp.entry.unit"))}" />`;
      const units = [line.product.unit, ...(line.product.units || []).map((u) => u.name)];
      if (line.fixedUnit || units.length < 2) return `<span class="buy-unit">${escapeHtml(line.unit)}</span>`;
      return `<select data-f="unit" aria-label="${escapeHtml(t("erp.entry.unit"))}">${units.map((u) => opt(u, u, u === line.unit)).join("")}</select>`;
    }
    function gstCell(line) {
      const rates = RATES.includes(Number(line.gst)) ? RATES : [...RATES, Number(line.gst)].sort((a, b) => a - b);
      return `<select data-f="gst" aria-label="${escapeHtml(t("erp.buy.col.gst"))}">${rates.map((r) => opt(String(r), `${r}%`, Number(line.gst) === r)).join("")}</select>`;
    }
    function rowHtml(line) {
      const p = line.product;
      const tracking = p?.tracking || "none";
      const extraRow = p && tracking !== "none" && stock(line)
        ? `<tr class="buy-line__extra" data-key="${line.key}"><td colspan="${goodsOnly ? 6 : 9}"><div class="buy-extra">
            ${tracking === "batch" ? `<label>${escapeHtml(t("erp.entry.batch"))} <input type="text" data-f="batchNo" maxlength="40" value="${escapeHtml(line.batchNo || "")}" /></label>
              <label>${escapeHtml(t("erp.entry.expiry"))} <input type="date" data-f="expiry" value="${escapeHtml(line.expiry || "")}" /></label>` : ""}
            ${tracking === "serial" ? `<label class="buy-extra__serials">${escapeHtml(t("erp.buy.serials"))} <input type="text" data-f="serials" spellcheck="false" value="${escapeHtml(line.serials || "")}" /></label>` : ""}
          </div></td></tr>`
        : "";
      return `<tr class="buy-line" data-key="${line.key}">
        <td class="buy-item">${p
          ? `<b>${escapeHtml(line.name)}</b>${line.left != null ? `<small class="erp-sub">${escapeHtml(t("erp.buy.leftOnOrder", { qty: erpFmt.qty(line.left), unit: line.unit }))}</small>` : p.sku ? `<small class="erp-sub">${escapeHtml(p.sku)}</small>` : ""}`
          : `<input type="text" data-f="name" maxlength="200" value="${escapeHtml(line.name)}" placeholder="${escapeHtml(t("erp.buy.freePh"))}" aria-label="${escapeHtml(t("erp.buy.col.item"))}" />`}</td>
        ${goodsOnly ? "" : `<td class="buy-hsn" data-label="${escapeHtml(t("erp.buy.col.hsn"))}"><input type="text" data-f="hsnSac" maxlength="8" inputmode="numeric" value="${escapeHtml(line.hsnSac || "")}" aria-label="${escapeHtml(t("erp.buy.col.hsn"))}" /></td>`}
        <td class="num" data-label="${escapeHtml(t("erp.col.quantity"))}"><input type="number" data-f="quantity" min="0" step="any" inputmode="decimal" value="${escapeHtml(line.quantity)}" aria-label="${escapeHtml(t("erp.col.quantity"))}" /></td>
        <td data-label="${escapeHtml(t("erp.entry.unit"))}">${unitCell(line)}</td>
        <td class="num" data-label="${escapeHtml(t("erp.buy.col.rate"))}"><input type="number" data-f="price" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(line.price)}" aria-label="${escapeHtml(t("erp.buy.col.rate"))}"${line.fixedRate ? " readonly" : ""} /></td>
        ${goodsOnly ? "" : `<td class="num" data-label="${escapeHtml(t("erp.buy.col.disc"))}"><input type="number" data-f="discount" min="0" max="100" step="0.01" inputmode="decimal" value="${escapeHtml(line.discount || "")}" aria-label="${escapeHtml(t("erp.buy.col.disc"))}" /></td>
          <td class="num" data-label="${escapeHtml(t("erp.buy.col.gst"))}">${gstCell(line)}</td>`}
        <td class="num buy-amount" data-amount data-label="${escapeHtml(t("erp.buy.col.amount"))}"></td>
        <td class="buy-remove"><button type="button" class="icon-btn" data-remove aria-label="${escapeHtml(t("erp.buy.remove"))}"><i class="fa-solid fa-xmark"></i></button></td>
      </tr>${extraRow}`;
    }

    function refreshTotals() {
      const inter = interState();
      const totals = totalsOf(state.lines, inter, { roundOff: roundOff(), ...extra() });
      state.lines.forEach((line, index) => {
        const cell = body.querySelector(`tr.buy-line[data-key="${line.key}"] [data-amount]`);
        if (cell) cell.textContent = money(goodsOnly ? totals.priced[index].taxable : totals.priced[index].total);
      });
      const box = root.querySelector("[data-totals]");
      if (box) box.innerHTML = state.lines.length ? totalsHtml(totals, inter, extra()) : "";
      root.querySelector("[data-none]").hidden = state.lines.length > 0;
      onChange(totals);
      return totals;
    }
    function render() {
      body.innerHTML = state.lines.map(rowHtml).join("");
      root.querySelector(".buy-lines").hidden = !state.lines.length;
      refreshTotals();
    }
    const lineOf = (key) => state.lines.find((l) => String(l.key) === String(key));

    function add(values) {
      state.key += 1;
      state.lines.push({ key: state.key, productId: "", product: null, name: "", hsnSac: "", unit: "", quantity: "1", price: "", discount: "", gst: "18", ...values });
      render();
    }
    function addProduct(product, values = {}) {
      const existing = !values.poLineId && state.lines.find((l) => String(l.productId) === String(product.id) && !l.poLineId && l.unit === product.unit);
      if (existing) {
        existing.quantity = String(q3(Number(existing.quantity || 0) + 1));
        render();
        return;
      }
      add({
        productId: String(product.id), product, name: product.name, hsnSac: product.hsnSac || "", unit: product.unit || "",
        price: usualRate(product, product.unit), gst: String(product.gstRatePct ?? 0), ...values,
      });
    }
    const q3 = (n) => Math.round(n * 1000) / 1000;

    body.addEventListener("input", (event) => {
      const field = event.target.dataset.f;
      const line = field && lineOf(event.target.closest("tr").dataset.key);
      if (!line) return;
      line[field] = event.target.value;
      refreshTotals();
    });
    body.addEventListener("change", (event) => {
      const field = event.target.dataset.f;
      const line = field && lineOf(event.target.closest("tr").dataset.key);
      if (!line) return;
      if (field === "unit" && line.product) {
        // A rate that was the usual one follows the unit (a box of 12 costs 12 pieces).
        if (line.price === usualRate(line.product, line.unit)) line.price = usualRate(line.product, event.target.value);
        line.unit = event.target.value;
        render();
        return;
      }
      line[field] = event.target.value;
      refreshTotals();
    });
    body.addEventListener("click", (event) => {
      if (!event.target.closest("[data-remove]")) return;
      const key = event.target.closest("tr").dataset.key;
      state.lines = state.lines.filter((l) => String(l.key) !== String(key));
      render();
    });
    root.querySelector("[data-free]")?.addEventListener("click", () => {
      add({ gst: "18" });
      body.querySelector(`tr.buy-line[data-key="${state.key}"] [data-f="name"]`)?.focus();
    });
    const pickInput = root.querySelector("[data-pick]");
    suggest(pickInput, root.querySelector("[data-suggestions]"), {
      search: async (q) => (await crmApi(`/erp/purchase/products?limit=8&q=${encodeURIComponent(q)}`)).map((p) => ({
        id: p.id, product: p, html: `<b>${escapeHtml(p.name)}</b> <small>${escapeHtml([p.sku, p.quantity == null ? "" : `${erpFmt.qty(p.quantity)} ${p.unit}`, p.purchasePricePaise == null ? "" : `${money(p.purchasePricePaise)}/${p.unit}`].filter(Boolean).join(" · "))}</small>`,
      })),
      pick: (id, item) => {
        pickInput.value = "";
        addProduct(item.product);
        pickInput.focus();
      },
      enter: async (code) => {
        const [product] = await crmApi(`/erp/purchase/products?code=${encodeURIComponent(code)}`).catch(() => []);
        if (!product) return false;
        pickInput.value = "";
        addProduct(product);
        return true;
      },
    });

    // The lines for the server. A line with nothing in it is left out.
    function payload() {
      return state.lines.filter((l) => Number(l.quantity) > 0 && (l.productId || l.name.trim())).map((l) => {
        const serials = String(l.serials || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
        const base = {
          ...(l.productId ? { productId: l.productId } : { name: l.name.trim() }), quantity: Number(l.quantity), ...(l.unit && { unit: l.unit }),
          ...(toPaise(l.price) != null && { unitPricePaise: Math.max(toPaise(l.price), 0) }), ...(l.poLineId && { poLineId: l.poLineId }),
          ...(l.batchNo && { batchNo: l.batchNo.trim() }), ...(l.expiry && { expiry: `${l.expiry}T00:00:00+05:30` }), ...(serials.length && { serials }),
        };
        if (goodsOnly) return base;
        return { ...base, hsnSac: String(l.hsnSac || "").trim(), discountType: "percent", discountValue: Number(l.discount) || 0, gstRatePct: Number(l.gst) || 0 };
      });
    }

    render();
    return {
      add, addProduct, payload, refresh: render, totals: refreshTotals,
      set(lines) {
        state.lines = [];
        for (const line of lines) {
          state.key += 1;
          state.lines.push({ key: state.key, productId: "", product: null, name: "", hsnSac: "", unit: "", quantity: "1", price: "", discount: "", gst: "0", ...line });
        }
        render();
      },
      count: () => state.lines.length,
      focusPicker: () => pickInput.focus(),
    };
  }

  // A saved line back into the editor (a product line keeps what its product needs).
  function editorLine(line, product = null) {
    return {
      productId: line.productId ? String(line.productId) : "", product: line.productId ? product || { id: line.productId, name: line.name, unit: line.unit, units: [], tracking: "none" } : null,
      name: line.name, hsnSac: line.hsnSac || "", unit: line.unit || "", quantity: String(line.quantity), price: inputRupees(line.unitPricePaise),
      discount: line.discountType === "percent" && line.discountValue ? String(line.discountValue) : "", gst: String(line.gstRatePct ?? 0),
    };
  }
  // The products of some lines, with their units and tracking (for the editor): id → product.
  async function productsOf(ids) {
    const unique = [...new Set(ids.filter(Boolean).map(String))];
    if (!unique.length) return new Map();
    try {
      const found = await crmApi(`/erp/purchase/products?ids=${unique.slice(0, 100).join(",")}`);
      return new Map(found.map((p) => [String(p.id), p]));
    } catch {
      return new Map();
    }
  }

  return {
    RATES, toPaise, inputRupees, money, badge, opt, may, params, context, godownOptions, interStateFor, blockedText,
    totalsOf, totalsHtml, suggest, supplierPicker, lineEditor, editorLine, productsOf,
  };
})();
