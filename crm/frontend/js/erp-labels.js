/**
 * erp-labels.js — agreem360 ERP → Barcode labels (D157; docs/ERP.md): the products ticked on Stock
 * (erp-labels.html?ids=…), each with its name, price with GST and a Code 128 barcode of its barcode
 * (or SKU), as many copies as asked, on A4 sheets (3 × 8) or a 50 × 25 mm label printer; products
 * with neither get a barcode made from their id, saved to the product (so a scanner finds it).
 * GET /erp/stock?ids=, PATCH /erp/stock/:id { barcode }, js/barcode.js.
 */
(function erpLabels() {
  const $ = (id) => document.getElementById(id);
  const ids = (new URLSearchParams(window.location.search).get("ids") || "").split(",").filter((id) => /^[a-f0-9]{24}$/i.test(id)).slice(0, 100);
  let products = [];
  const copies = new Map();
  const company = getCompanyInfo()?.name || "";

  const codeOf = (p) => p.barcode || p.sku || "";
  const withGst = (p) => Math.round((p.pricePaise || 0) * (1 + (p.gstRatePct || 0) / 100));

  function renderList() {
    const missing = products.filter((p) => !codeOf(p));
    $("lbMissing").hidden = !missing.length;
    $("lbMissingText").textContent = t("erp.labels.missing", { n: missing.length });
    $("lbList").innerHTML = products.length
      ? `<ul class="erp-label-list">${products.map((p) => `<li>
          <span><b>${escapeHtml(p.name)}</b><small class="erp-sub">${escapeHtml(codeOf(p) || t("erp.labels.noCode"))}</small></span>
          <label class="erp-label-copies">${escapeHtml(t("erp.labels.copies"))} <input type="number" min="0" max="500" value="${copies.get(String(p.id)) ?? 1}" data-copies="${escapeHtml(p.id)}" /></label>
        </li>`).join("")}</ul>`
      : `<p class="erp-empty">${escapeHtml(t("erp.labels.none"))}</p>`;
    renderSheet();
  }

  function labelHtml(p) {
    const code = codeOf(p);
    let bars = "";
    try {
      bars = code ? code128.svg(code, { height: 40, module: 1.4 }) : "";
    } catch {
      bars = "";
    }
    return `<div class="erp-label">
      ${$("lbCompany").checked && company ? `<small class="erp-label__company">${escapeHtml(company)}</small>` : ""}
      <b class="erp-label__name">${escapeHtml(p.name)}</b>
      ${$("lbPrice").checked ? `<span class="erp-label__price">${escapeHtml(erpFmt.rupees(withGst(p)))}${p.gstRatePct ? ` <small>${escapeHtml(t("erp.labels.inclGst"))}</small>` : ""}</span>` : ""}
      ${bars ? `<span class="erp-label__bars">${bars}</span><small class="erp-label__code" translate="no">${escapeHtml(code)}</small>` : `<small class="erp-label__code">${escapeHtml(t("erp.labels.noCode"))}</small>`}
    </div>`;
  }

  function renderSheet() {
    const labels = products.flatMap((p) => Array.from({ length: Math.max(0, Math.min(500, Number(copies.get(String(p.id)) ?? 1) || 0)) }, () => labelHtml(p)));
    $("lbSheet").className = `erp-sheet erp-sheet--${$("lbLayout").value}`;
    $("lbSheet").innerHTML = labels.join("");
    $("lbCount").textContent = t("erp.labels.count", { n: labels.length });
    $("lbPrint").disabled = !labels.length;
  }

  async function load() {
    if (!ids.length) {
      renderList();
      return;
    }
    try {
      products = (await crmApi(`/erp/stock?status=all&limit=100&ids=${ids.join(",")}`)).items;
    } catch (error) {
      $("lbList").innerHTML = `<p class="erp-empty">${escapeHtml(apiErrorMessage(error, t("erp.loadFailed")))}</p>`;
      return;
    }
    renderList();
  }

  // A barcode for each product with none: "AG" and the end of its id, saved to the product.
  async function giveCodes() {
    $("lbGive").disabled = true;
    let made = 0;
    for (const product of products.filter((p) => !codeOf(p))) {
      const code = `AG${String(product.id).slice(-10).toUpperCase()}`;
      try {
        await crmApi(`/erp/stock/${encodeURIComponent(product.id)}`, jsonRequest("PATCH", { barcode: code }));
        product.barcode = code;
        made += 1;
      } catch (error) {
        showToast(apiErrorMessage(error, t("erp.item.saveFailed")), "error");
      }
    }
    $("lbGive").disabled = false;
    if (made) showToast(t("erp.labels.made", { n: made }), "success");
    renderList();
  }

  $("lbList").addEventListener("input", (event) => {
    const input = event.target.closest("[data-copies]");
    if (!input) return;
    copies.set(input.dataset.copies, input.value);
    renderSheet();
  });
  ["lbLayout", "lbPrice", "lbCompany"].forEach((id) => $(id).addEventListener("change", renderSheet));
  $("lbGive").addEventListener("click", giveCodes);
  $("lbPrint").addEventListener("click", () => window.print());
  crmI18n.ready.then(load); // its words, even with no product to show
})();
