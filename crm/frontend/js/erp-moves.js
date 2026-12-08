/**
 * erp-moves.js — agreem360 ERP → Stock ledger (D157; docs/ERP.md): every line of stock in and out,
 * newest first, by product, godown, kind and dates; a spreadsheet of the same lines; a person's
 * entry undone (its reversing lines); a new entry (js/erp-entry.js).
 * GET /erp/stock/moves, GET /erp/stock/moves.csv, POST /erp/stock/moves/:id/undo.
 */
(function erpMoves() {
  const $ = (id) => document.getElementById(id);
  const LIMIT = 50;
  const KINDS = ["opening", "adjust_in", "adjust_out", "transfer_in", "transfer_out", "receipt", "purchase_return", "sale", "sale_return", "challan_out", "challan_in", "consumption", "consumption_return", "production_in", "production_undo", "reconcile"];
  const state = { page: 1, items: [], productId: "", timer: null };
  const manager = isOrgManager();
  const member = getCurrentMember() || {};
  const canDelete = manager || (member.permissions || []).includes("inventory:delete");

  function filters() {
    const params = new URLSearchParams();
    if (state.productId) params.set("productId", state.productId);
    if ($("mvGodown").value) params.set("godownId", $("mvGodown").value);
    if ($("mvKind").value) params.set("kind", $("mvKind").value);
    if ($("mvFrom").value) params.set("from", $("mvFrom").value);
    if ($("mvTo").value) params.set("to", $("mvTo").value);
    return params;
  }

  function rowHtml(m) {
    const ref = m.ref.kind === "order" && m.ref.id ? `<a href="Orders.html?id=${encodeURIComponent(m.ref.id)}">${escapeHtml(m.ref.number || t("erp.kind.sale"))}</a>` : escapeHtml(m.ref.number || "");
    return `<tr class="${m.reversedBy || m.reverses ? "is-undone" : ""}">
      <td>${escapeHtml(erpFmt.day(m.at))}</td>
      <td><b>${escapeHtml(m.product.name)}</b>${m.product.sku ? `<small class="erp-sub">${escapeHtml(m.product.sku)}</small>` : ""}</td>
      <td>${escapeHtml(m.godown.name)}</td>
      <td>${escapeHtml(erpFmt.kind(m.kind))}${m.reason ? `<small class="erp-sub">${escapeHtml(erpFmt.reason(m.reason))}</small>` : ""}${m.reversedBy ? `<small class="erp-undone">${escapeHtml(t("erp.item.undone"))}</small>` : ""}</td>
      <td class="num ${m.quantity > 0 ? "is-in" : "is-out"}">${escapeHtml(erpFmt.signed(m.quantity))} <small>${escapeHtml(m.product.unit)}</small>${m.entered ? `<small class="erp-sub">${escapeHtml(`${erpFmt.qty(m.entered.quantity)} ${m.entered.unit}`)}</small>` : ""}</td>
      <td>${escapeHtml([m.batchNo, m.expiry && erpFmt.day(m.expiry)].filter(Boolean).join(" · "))}${m.serials.length ? `<small class="erp-sub">${escapeHtml(m.serials.join(", "))}</small>` : ""}</td>
      <td class="num">${escapeHtml(erpFmt.rupees(m.valuePaise))}</td>
      <td>${ref}${m.note ? `<small class="erp-sub">${escapeHtml(m.note)}</small>` : ""}</td>
      <td>${escapeHtml(m.byName)}</td>
      <td>${canDelete && erpFmt.canUndo(m) ? `<button type="button" class="btn btn-outline btn-sm" data-undo="${escapeHtml(m.id)}">${escapeHtml(t("erp.item.undo"))}</button>` : ""}</td>
    </tr>`;
  }

  function render(more, total) {
    $("mvCount").textContent = total ? t("erp.moves.count", { n: total.toLocaleString("en-IN") }) : "";
    $("mvTable").innerHTML = state.items.length
      ? `<table>
          <thead><tr><th>${escapeHtml(t("erp.col.date"))}</th><th>${escapeHtml(t("erp.col.product"))}</th><th>${escapeHtml(t("erp.col.godown"))}</th><th>${escapeHtml(t("erp.col.kind"))}</th><th class="num">${escapeHtml(t("erp.col.quantity"))}</th><th>${escapeHtml(t("erp.col.batch"))}</th><th class="num">${escapeHtml(t("erp.col.value"))}</th><th>${escapeHtml(t("erp.col.ref"))}</th><th>${escapeHtml(t("erp.col.by"))}</th><th><span class="sr-only">${escapeHtml(t("erp.item.undo"))}</span></th></tr></thead>
          <tbody>${state.items.map(rowHtml).join("")}</tbody>
        </table>`
      : `<p class="erp-empty">${escapeHtml(t("erp.moves.none"))}</p>`;
    $("mvMore").hidden = !more;
  }

  async function load({ more = false } = {}) {
    state.page = more ? state.page + 1 : 1;
    const params = filters();
    params.set("page", String(state.page));
    params.set("limit", String(LIMIT));
    try {
      const data = await crmApi(`/erp/stock/moves?${params}`);
      state.items = more ? state.items.concat(data.items) : data.items;
      render(data.pagination.hasNextPage, data.pagination.total);
    } catch (error) {
      $("mvTable").innerHTML = `<p class="erp-empty">${escapeHtml(error.status === 403 ? t(error.code === "APP_OFF" ? "erp.off.title" : "erp.stock.noAccess") : apiErrorMessage(error, t("erp.loadFailed")))}</p>`;
    }
  }

  async function loadGodowns() {
    try {
      const godowns = await crmApi("/erp/godowns");
      $("mvGodown").innerHTML = `<option value="">${escapeHtml(t("erp.stock.allGodowns"))}</option>${godowns.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join("")}`;
    } catch {
      /* the list still works without the filter */
    }
  }

  // The product filter: type, then choose one of the matches.
  async function suggest() {
    const q = $("mvProduct").value.trim();
    if (!q) {
      state.productId = "";
      $("mvSuggest").hidden = true;
      load();
      return;
    }
    try {
      const { items } = await crmApi(`/erp/stock?status=all&limit=8&q=${encodeURIComponent(q)}`);
      $("mvSuggest").innerHTML = items.length
        ? items.map((p) => `<li role="option"><button type="button" data-mv-pick="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button></li>`).join("")
        : `<li class="ee-none">${escapeHtml(t("erp.entry.noMatch"))}</li>`;
      $("mvSuggest").hidden = false;
    } catch {
      $("mvSuggest").hidden = true;
    }
  }

  // The kinds in the person's language, once the texts are in.
  crmI18n.ready.then(() => {
    $("mvKind").innerHTML = `<option value="">${escapeHtml(t("erp.moves.allKinds"))}</option>${KINDS.map((k) => `<option value="${k}">${escapeHtml(erpFmt.kind(k))}</option>`).join("")}`;
  });
  ["mvGodown", "mvKind", "mvFrom", "mvTo"].forEach((id) => $(id).addEventListener("change", () => load()));
  $("mvProduct").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(suggest, 250);
  });
  $("mvSuggest").addEventListener("click", (event) => {
    const pick = event.target.closest("[data-mv-pick]");
    if (!pick) return;
    state.productId = pick.dataset.mvPick;
    $("mvProduct").value = pick.textContent;
    $("mvSuggest").hidden = true;
    load();
  });
  $("mvMore").addEventListener("click", () => load({ more: true }));
  $("mvCsv").addEventListener("click", async () => {
    try {
      await crmDownload(`/erp/stock/moves.csv?${filters()}`, `stock-ledger-${erpFmt.indiaToday()}.csv`);
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.moves.csvFailed")), "error");
    }
  });
  $("mvEntry").addEventListener("click", () => erpEntry.open({ type: "in", onDone: () => load() }));
  $("mvTable").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-undo]");
    if (!button || !window.confirm(t("erp.item.undoConfirm"))) return;
    button.disabled = true;
    try {
      await crmApi(`/erp/stock/moves/${encodeURIComponent(button.dataset.undo)}/undo`, { method: "POST" });
      showToast(t("erp.item.undoneToast"), "success");
      load();
    } catch (error) {
      button.disabled = false;
      showToast(apiErrorMessage(error, t("erp.item.undoFailed")), "error");
    }
  });
  if (!isOrgManager() && member.role === "viewer") $("mvEntry").hidden = true;

  loadGodowns();
  load();
})();
