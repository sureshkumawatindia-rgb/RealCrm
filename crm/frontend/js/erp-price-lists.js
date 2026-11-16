/**
 * erp-price-lists.js — agreem360 ERP → Price lists (D159; docs/ERP.md section 6): wholesale, dealer,
 * retail … A list sells every product at its selling price less its discount, or at a rate of its
 * own; customers on a list get its prices on quotations, delivery challans and the counter bill;
 * the default list is the counter's. A list's window: its discount and name, its own rates
 * (products searched, the selling price beside), its customers; archive and bring back.
 * GET/POST /erp/price-lists, GET/PATCH /erp/price-lists/:id, POST …/items, …/customers.
 */
(function erpPriceLists() {
  const $ = (id) => document.getElementById(id);
  const { money, toPaise, inputRupees, may } = erpBuy;
  const state = { lists: [], open: null };
  const canEdit = may("edit");

  async function load() {
    try {
      state.lists = await crmApi("/erp/price-lists");
      $("plTable").innerHTML = state.lists.length
        ? `<table>
            <thead><tr><th>${escapeHtml(t("erp.pl.col.name"))}</th><th class="num">${escapeHtml(t("erp.pl.col.discount"))}</th><th class="num">${escapeHtml(t("erp.pl.col.rates"))}</th><th class="num">${escapeHtml(t("erp.pl.col.customers"))}</th><th>${escapeHtml(t("erp.col.state"))}</th></tr></thead>
            <tbody>${state.lists.map((l) => `<tr data-open="${escapeHtml(l.id)}" tabindex="0"${l.active ? "" : ' class="is-undone"'}>
              <td><b>${escapeHtml(l.name)}</b>${l.notes ? `<small class="erp-sub">${escapeHtml(l.notes)}</small>` : ""}</td>
              <td class="num">${l.discountPct ? `${escapeHtml(erpFmt.qty(l.discountPct))}%` : "—"}</td>
              <td class="num">${escapeHtml(String(l.items))}</td>
              <td class="num">${escapeHtml(String(l.customers))}</td>
              <td>${l.isDefault ? `<span class="badge badge-success">${escapeHtml(t("erp.pl.isDefault"))}</span>` : ""}${l.active ? "" : ` <span class="badge badge-neutral">${escapeHtml(t("erp.godown.archived"))}</span>`}</td>
            </tr>`).join("")}</tbody>
          </table>`
        : `<p class="erp-empty">${escapeHtml(t("erp.pl.empty"))}</p>`;
    } catch (error) {
      $("plTable").innerHTML = `<p class="erp-empty">${escapeHtml(erpBuy.blockedText(error))}</p>`;
      $("plAdd").hidden = true;
    }
  }

  // --- add ---------------------------------------------------------------------------------------------
  function openForm() {
    $("plName").value = "";
    $("plDiscount").value = "";
    $("plDefault").checked = !state.lists.some((l) => l.isDefault && l.active);
    $("plNotes").value = "";
    $("plError").hidden = true;
    $("plModal").classList.add("open");
    $("plName").focus();
  }
  const closeForm = () => $("plModal").classList.remove("open");
  $("plForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!$("plName").value.trim()) {
      $("plError").textContent = t("erp.pl.nameNeeded");
      $("plError").hidden = false;
      return;
    }
    $("plSave").disabled = true;
    try {
      const made = await crmApi("/erp/price-lists", jsonRequest("POST", {
        name: $("plName").value.trim(), discountPct: Number($("plDiscount").value) || 0, isDefault: $("plDefault").checked, notes: $("plNotes").value.trim(),
      }));
      closeForm();
      showToast(t("erp.pl.added", { name: made.name }), "success");
      await load();
      openWindow(made.id);
    } catch (error) {
      $("plError").textContent = apiErrorMessage(error, t("erp.pl.failed"));
      $("plError").hidden = false;
    } finally {
      $("plSave").disabled = false;
    }
  });

  // --- a list's window ------------------------------------------------------------------------------------
  function windowHtml(l) {
    return `
      ${canEdit ? `<form class="buy-details" id="plEdit" novalidate>
        <div class="field-row">
          <div class="field"><label for="peName">${escapeHtml(t("erp.pl.col.name"))}</label><input id="peName" type="text" maxlength="60" value="${escapeHtml(l.name)}" /></div>
          <div class="field"><label for="peDiscount">${escapeHtml(t("erp.pl.discount"))}</label><input id="peDiscount" type="number" min="0" max="100" step="0.01" inputmode="decimal" value="${escapeHtml(String(l.discountPct || ""))}" /></div>
        </div>
        <div class="data-actions">
          ${l.active && !l.isDefault ? `<button class="btn btn-outline btn-sm" type="button" data-default>${escapeHtml(t("erp.pl.makeDefault"))}</button>` : ""}
          <button class="btn btn-outline btn-sm" type="button" data-archive="${l.active ? "1" : "0"}">${escapeHtml(t(l.active ? "erp.godown.archive" : "erp.godown.restore"))}</button>
          <button class="btn btn-primary btn-sm" type="submit">${escapeHtml(t("common.save"))}</button>
        </div>
      </form>` : ""}
      <h4 class="erp-item-h">${escapeHtml(t("erp.pl.ownRates"))}</h4>
      <p class="settings-hint">${escapeHtml(t("erp.pl.ownRatesHint", { pct: erpFmt.qty(l.discountPct || 0) }))}</p>
      ${canEdit ? `<div class="ee-product buy-pick"><input type="search" id="plProduct" autocomplete="off" placeholder="${escapeHtml(t("erp.pl.addRate"))}" aria-label="${escapeHtml(t("erp.pl.addRate"))}" /><ul class="ee-suggest" id="plProductList" role="listbox" hidden></ul></div>` : ""}
      ${l.rates.length ? `<div class="report-table buy-lines"><table>
        <thead><tr><th>${escapeHtml(t("erp.col.product"))}</th><th class="num">${escapeHtml(t("erp.pl.col.selling"))}</th><th class="num">${escapeHtml(t("erp.pl.col.rate"))}</th><th></th></tr></thead>
        <tbody>${l.rates.map((r) => `<tr class="buy-line" data-product="${escapeHtml(r.productId)}">
          <td class="buy-item"><b>${escapeHtml(r.name)}</b>${r.sku ? `<small class="erp-sub">${escapeHtml(r.sku)}</small>` : ""}</td>
          <td class="num" data-label="${escapeHtml(t("erp.pl.col.selling"))}">${escapeHtml(money(r.sellingPricePaise))}/${escapeHtml(r.unit)}</td>
          <td class="num" data-label="${escapeHtml(t("erp.pl.col.rate"))}">${canEdit ? `<input type="number" data-rate min="0" step="0.01" inputmode="decimal" value="${escapeHtml(inputRupees(r.pricePaise))}" aria-label="${escapeHtml(t("erp.pl.col.rate"))}" />` : escapeHtml(money(r.pricePaise))}</td>
          <td class="buy-remove">${canEdit ? `<button type="button" class="icon-btn" data-unrate aria-label="${escapeHtml(t("erp.buy.remove"))}"><i class="fa-solid fa-xmark"></i></button>` : ""}</td>
        </tr>`).join("")}</tbody>
      </table></div>` : `<p class="erp-empty">${escapeHtml(t("erp.pl.noRates"))}</p>`}
      <h4 class="erp-item-h">${escapeHtml(t("erp.pl.customers"))}</h4>
      ${canEdit ? `<div class="ee-product buy-pick"><input type="search" id="plCustomer" autocomplete="off" placeholder="${escapeHtml(t("erp.pl.addCustomer"))}" aria-label="${escapeHtml(t("erp.pl.addCustomer"))}" /><ul class="ee-suggest" id="plCustomerList" role="listbox" hidden></ul></div>` : ""}
      ${l.customers.length ? `<ul class="erp-list buy-list">${l.customers.map((c) => `<li>
        <span><b>${escapeHtml(c.company || c.name)}</b> <small>${escapeHtml([c.company ? c.name : "", c.city].filter(Boolean).join(" · "))}</small></span>
        <span class="erp-list__right">${canEdit ? `<button type="button" class="btn btn-outline btn-sm" data-uncustomer="${escapeHtml(c.id)}">${escapeHtml(t("erp.pl.takeOff"))}</button>` : ""}</span>
      </li>`).join("")}</ul>` : `<p class="erp-empty">${escapeHtml(t("erp.pl.noCustomers"))}</p>`}`;
  }

  async function act(path, body, done) {
    try {
      const fresh = await crmApi(`/erp/price-lists/${encodeURIComponent(state.open.id)}${path}`, jsonRequest(path ? "POST" : "PATCH", body));
      if (done) showToast(t(done, { name: fresh.name }), "success");
      render(fresh);
      load();
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.pl.failed")), "error");
    }
  }

  function render(l) {
    state.open = l;
    $("plWinTitle").textContent = l.name;
    $("plWinFacts").innerHTML = [
      escapeHtml(l.discountPct ? t("erp.pl.factsPct", { pct: erpFmt.qty(l.discountPct) }) : t("erp.pl.factsSelling")),
      l.isDefault ? `<span class="badge badge-success">${escapeHtml(t("erp.pl.isDefault"))}</span>` : "",
    ].filter(Boolean).join(" · ");
    $("plWinBody").innerHTML = windowHtml(l);
    if (!canEdit) return;
    erpBuy.suggest($("plProduct"), $("plProductList"), {
      search: async (q) => (await crmApi(`/erp/sales/products?limit=8&q=${encodeURIComponent(q)}`)).map((p) => ({
        id: p.id, product: p, html: `<b>${escapeHtml(p.name)}</b> <small>${escapeHtml([p.sku, money(p.pricePaise)].filter(Boolean).join(" · "))}</small>`,
      })),
      pick: (id, item) => {
        const rate = Math.round((item.product.pricePaise * (100 - (l.discountPct || 0))) / 100);
        act("/items", { productId: id, pricePaise: rate }, "erp.pl.rateAdded");
      },
    });
    erpSell.customerPicker($("plCustomer"), $("plCustomerList"), (c) => act("/customers", { contactId: c.id, on: true }, "erp.pl.customerAdded"));
  }

  async function openWindow(id) {
    try {
      render(await crmApi(`/erp/price-lists/${encodeURIComponent(id)}`));
      $("plWin").classList.add("open");
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.loadFailed")), "error");
    }
  }
  const closeWindow = () => {
    $("plWin").classList.remove("open");
    state.open = null;
  };

  $("plWinBody").addEventListener("submit", (event) => {
    if (event.target.id !== "plEdit") return;
    event.preventDefault();
    act("", { name: $("peName").value.trim(), discountPct: Number($("peDiscount").value) || 0 }, "erp.pl.saved");
  });
  $("plWinBody").addEventListener("click", (event) => {
    if (event.target.closest("[data-default]")) act("", { isDefault: true }, "erp.pl.saved");
    const archive = event.target.closest("[data-archive]");
    if (archive) act("", { active: archive.dataset.archive !== "1" }, "erp.pl.saved");
    const unrate = event.target.closest("[data-unrate]");
    if (unrate) act("/items", { productId: unrate.closest("tr").dataset.product, pricePaise: null });
    const off = event.target.closest("[data-uncustomer]");
    if (off) act("/customers", { contactId: off.dataset.uncustomer, on: false });
  });
  $("plWinBody").addEventListener("change", (event) => {
    if (!event.target.matches("[data-rate]")) return;
    const pricePaise = toPaise(event.target.value);
    if (pricePaise == null || pricePaise < 0) return;
    act("/items", { productId: event.target.closest("tr").dataset.product, pricePaise });
  });

  for (const overlay of [$("plModal"), $("plWin")]) {
    const close = overlay.id === "plModal" ? closeForm : closeWindow;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) close();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
  $("plTable").addEventListener("click", (event) => {
    const row = event.target.closest("[data-open]");
    if (row) openWindow(row.dataset.open);
  });
  $("plTable").addEventListener("keydown", (event) => {
    const row = event.target.closest("[data-open]");
    if (row && event.key === "Enter") openWindow(row.dataset.open);
  });
  $("plAdd").addEventListener("click", openForm);
  $("plAdd").hidden = !canEdit;

  crmI18n.ready.then(async () => {
    await load();
    if (erpBuy.params.get("id")) openWindow(erpBuy.params.get("id"));
  });
})();
