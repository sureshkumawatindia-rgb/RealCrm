/**
 * erp-entry.js — agreem360 ERP's stock pages, shared (D157; docs/ERP.md):
 * erpFmt — how stock is written (quantities, money, dates, the kinds of lines);
 * erpEntry — the stock entry: stock in, stock out, opening stock, moving between godowns and a
 * stock count, one product at a time (scanned or searched), in any of its units, with its batch
 * or serial numbers. erpEntry.open({ type, productId, godownId, onDone }).
 */
const erpFmt = (() => {
  const qty = (n) => Number(n || 0).toLocaleString(crmI18n.locale(), { maximumFractionDigits: 3 });
  const signed = (n) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${qty(Math.abs(n))}`;
  const rupees = (paise) => `₹${(Math.round(Number(paise || 0)) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString(crmI18n.locale(), { day: "numeric", month: "short", year: "numeric" }) : "");
  const kind = (k) => t(`erp.kind.${k}`);
  const reason = (r) => (r ? t(`erp.reason.${r}`) : "");
  const STATUS = { ok: ["badge-success", "erp.status.ok"], low: ["badge-warning", "erp.status.low"], out: ["badge-danger", "products.stock.out"], untracked: ["badge-neutral", "erp.status.untracked"] };
  const statusBadge = (status) => `<span class="badge ${STATUS[status]?.[0] || "badge-neutral"}">${escapeHtml(t(STATUS[status]?.[1] || "erp.status.untracked"))}</span>`;
  const MANUAL = ["opening", "adjustment", "transfer", "count"];
  const canUndo = (move) => MANUAL.includes(move.ref?.kind) && !move.reverses && !move.reversedBy;
  const indiaToday = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  return { qty, signed, rupees, day, kind, reason, statusBadge, canUndo, indiaToday };
})();

const erpEntry = (() => {
  const TYPES = ["in", "out", "opening", "transfer", "count"];
  const REASONS = { in: ["found", "count", "other"], out: ["damage", "expired", "sample", "own_use", "count", "other"] };
  const $ = (id) => document.getElementById(id);
  const state = { type: "in", item: null, godowns: [], onDone: null, suggest: [], timer: null, busy: false };
  let overlay = null;

  const opt = (value, label, selected = false) => `<option value="${escapeHtml(value)}"${selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
  const product = () => state.item?.product || null;
  const tracking = () => product()?.tracking || "none";
  const godownName = (id) => state.godowns.find((g) => String(g.id) === String(id))?.name || "";

  function build() {
    overlay = document.createElement("div");
    overlay.className = "modal-overlay erp-entry";
    overlay.id = "erpEntry";
    overlay.innerHTML = `
      <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="eeTitle">
        <div class="modal-head">
          <h3 id="eeTitle">${escapeHtml(t("erp.entry.title"))}</h3>
          <button class="icon-btn" type="button" id="eeClose" aria-label="${escapeHtml(t("common.close"))}"><i class="fa-solid fa-xmark"></i></button>
        </div>
        <div class="modal-body">
          <div class="ee-types" role="tablist" aria-label="${escapeHtml(t("erp.entry.title"))}">
            ${TYPES.map((type) => `<button type="button" role="tab" data-ee-type="${type}">${escapeHtml(t(`erp.entry.type.${type}`))}</button>`).join("")}
          </div>
          <p class="settings-hint" id="eeTypeHint"></p>
          <form id="eeForm" novalidate>
            <div class="field ee-product">
              <label for="eeProduct">${escapeHtml(t("erp.entry.product"))}</label>
              <input id="eeProduct" type="search" autocomplete="off" placeholder="${escapeHtml(t("erp.entry.productPh"))}" aria-autocomplete="list" aria-controls="eeSuggest" />
              <ul class="ee-suggest" id="eeSuggest" role="listbox" hidden></ul>
              <p class="ee-picked" id="eePicked" hidden></p>
            </div>
            <div class="field-row">
              <div class="field"><label for="eeGodown" id="eeGodownLabel">${escapeHtml(t("erp.entry.godown"))}</label><select id="eeGodown"></select></div>
              <div class="field" id="eeToField" hidden><label for="eeTo">${escapeHtml(t("erp.entry.to"))}</label><select id="eeTo"></select></div>
            </div>
            <p class="settings-hint" id="eeHave" hidden></p>
            <div class="field-row">
              <div class="field"><label for="eeQty" id="eeQtyLabel">${escapeHtml(t("erp.entry.quantity"))}</label><input id="eeQty" type="number" min="0" step="any" inputmode="decimal" /></div>
              <div class="field"><label for="eeUnit">${escapeHtml(t("erp.entry.unit"))}</label><select id="eeUnit"></select></div>
            </div>
            <div class="field" id="eeReasonField"><label for="eeReason">${escapeHtml(t("erp.entry.reason"))}</label><select id="eeReason"></select></div>
            <div class="field" id="eeCostField">
              <label for="eeCost">${escapeHtml(t("erp.entry.cost"))}</label>
              <input id="eeCost" type="number" min="0" step="0.01" inputmode="decimal" />
              <small class="settings-hint" id="eeCostHint"></small>
            </div>
            <div class="field-row" id="eeBatchRow" hidden>
              <div class="field"><label for="eeBatch">${escapeHtml(t("erp.entry.batch"))}</label><input id="eeBatch" type="text" maxlength="40" autocomplete="off" list="eeBatchList" /><datalist id="eeBatchList"></datalist></div>
              <div class="field" id="eeExpiryField"><label for="eeExpiry">${escapeHtml(t("erp.entry.expiry"))}</label><input id="eeExpiry" type="date" /></div>
            </div>
            <div class="field" id="eeSerialsField" hidden>
              <label for="eeSerials">${escapeHtml(t("erp.entry.serials"))}</label>
              <textarea id="eeSerials" rows="3" spellcheck="false"></textarea>
              <small class="settings-hint" id="eeSerialsHint"></small>
            </div>
            <div class="field-row">
              <div class="field"><label for="eeDate">${escapeHtml(t("erp.entry.date"))}</label><input id="eeDate" type="date" /></div>
              <div class="field"><label for="eeNote">${escapeHtml(t("erp.entry.note"))}</label><input id="eeNote" type="text" maxlength="300" /></div>
            </div>
            <p class="form-error" id="eeError" role="alert" hidden></p>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn btn-outline" type="button" id="eeAnother">${escapeHtml(t("erp.entry.saveAnother"))}</button>
          <button class="btn btn-primary" type="button" id="eeSave">${escapeHtml(t("common.save"))}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close();
      const tab = event.target.closest("[data-ee-type]");
      if (tab) setType(tab.dataset.eeType);
      const pick = event.target.closest("[data-ee-pick]");
      if (pick) choose(pick.dataset.eePick);
    });
    $("eeClose").addEventListener("click", close);
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
    $("eeProduct").addEventListener("input", () => {
      clearTimeout(state.timer);
      state.timer = setTimeout(search, 250);
    });
    $("eeProduct").addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      scan();
    });
    $("eeGodown").addEventListener("change", showHave);
    $("eeSave").addEventListener("click", () => save(false));
    $("eeAnother").addEventListener("click", () => save(true));
  }

  // --- the product -------------------------------------------------------------------------------
  async function search() {
    const q = $("eeProduct").value.trim();
    const list = $("eeSuggest");
    if (!q) {
      list.hidden = true;
      return;
    }
    try {
      state.suggest = (await crmApi(`/erp/stock?status=all&limit=8&q=${encodeURIComponent(q)}`)).items;
    } catch {
      state.suggest = [];
    }
    list.innerHTML = state.suggest.length
      ? state.suggest.map((p) => `<li role="option"><button type="button" data-ee-pick="${escapeHtml(p.id)}"><b>${escapeHtml(p.name)}</b> <small>${escapeHtml([p.sku, p.quantity == null ? "" : `${erpFmt.qty(p.quantity)} ${p.unit}`].filter(Boolean).join(" · "))}</small></button></li>`).join("")
      : `<li class="ee-none">${escapeHtml(t("erp.entry.noMatch"))}</li>`;
    list.hidden = false;
  }

  // Enter in the product box: a scanned barcode (or SKU) first, else the first match.
  async function scan() {
    const code = $("eeProduct").value.trim();
    if (!code) return;
    try {
      const found = await crmApi(`/erp/stock/lookup?code=${encodeURIComponent(code)}`);
      await choose(found.id);
    } catch {
      if (state.suggest[0]) await choose(state.suggest[0].id);
    }
  }

  async function choose(id) {
    $("eeSuggest").hidden = true;
    try {
      state.item = await crmApi(`/erp/stock/${encodeURIComponent(id)}`);
    } catch (error) {
      showError(apiErrorMessage(error, t("erp.entry.loadFailed")));
      return;
    }
    const p = product();
    $("eeProduct").value = p.name;
    $("eePicked").hidden = false;
    $("eePicked").innerHTML = `<b>${escapeHtml(p.name)}</b> · ${escapeHtml(t("erp.entry.inStock", { qty: erpFmt.qty(p.quantity || 0), unit: p.unit }))}${p.tracking !== "none" ? ` · ${escapeHtml(t(`erp.tracking.${p.tracking}`))}` : ""}`;
    $("eeUnit").innerHTML = [opt("", p.unit), ...(p.units || []).map((u) => opt(u.name, `${u.name} (= ${erpFmt.qty(u.factor)} ${p.unit})`))].join("");
    $("eeCostHint").textContent = p.avgCostPaise ? t("erp.entry.costHint", { cost: erpFmt.rupees(p.avgCostPaise), unit: p.unit }) : "";
    layout();
    $("eeQty").focus();
  }

  // --- the form for each kind of entry ------------------------------------------------------------
  function setType(type) {
    state.type = TYPES.includes(type) ? type : "in";
    overlay.querySelectorAll("[data-ee-type]").forEach((tab) => {
      const on = tab.dataset.eeType === state.type;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", String(on));
    });
    $("eeTypeHint").textContent = t(`erp.entry.hint.${state.type}`);
    layout();
  }

  function layout() {
    const type = state.type;
    const into = type === "in" || type === "opening";
    $("eeToField").hidden = type !== "transfer";
    $("eeGodownLabel").textContent = t(type === "transfer" ? "erp.entry.from" : "erp.entry.godown");
    $("eeQtyLabel").textContent = t(type === "count" ? "erp.entry.counted" : "erp.entry.quantity");
    $("eeReasonField").hidden = !(type === "in" || type === "out");
    if (type === "in" || type === "out") $("eeReason").innerHTML = REASONS[type].map((r) => opt(r, t(`erp.reason.${r}`))).join("");
    $("eeCostField").hidden = !into;
    const kind = tracking();
    $("eeBatchRow").hidden = kind !== "batch";
    $("eeExpiryField").hidden = !(into || type === "count");
    $("eeBatch").placeholder = t(into || type === "count" ? "erp.entry.batchPh" : "erp.entry.batchFefo");
    $("eeSerialsField").hidden = kind !== "serial" || type === "count";
    $("eeSerialsHint").textContent = kind === "serial" ? t(into ? "erp.entry.serialsIn" : "erp.entry.serialsOut", { list: (state.item?.serials.items || []).slice(0, 12).map((s) => s.serial).join(", ") || "—" }) : "";
    $("eeAnother").hidden = false;
    showHave();
  }

  // What is in the chosen godown now (and its batches, for the batch box).
  function showHave() {
    const item = state.item;
    const have = $("eeHave");
    if (!item) {
      have.hidden = true;
      return;
    }
    const godownId = $("eeGodown").value;
    const here = item.balances.filter((b) => String(b.godown.id) === String(godownId));
    const quantity = here.reduce((sum, b) => sum + b.quantity, 0);
    have.hidden = false;
    have.textContent = t("erp.entry.have", { qty: erpFmt.qty(quantity), unit: item.product.unit, godown: godownName(godownId) });
    $("eeBatchList").innerHTML = here.filter((b) => b.batchNo).map((b) => `<option value="${escapeHtml(b.batchNo)}">${escapeHtml(`${erpFmt.qty(b.quantity)} · ${b.expiry ? erpFmt.day(b.expiry) : ""}`)}</option>`).join("");
  }

  async function loadGodowns() {
    state.godowns = (await crmApi("/erp/godowns")).filter((g) => g.active);
    const options = state.godowns.map((g) => opt(g.id, g.isDefault ? `${g.name} · ${t("erp.godown.default")}` : g.name)).join("");
    $("eeGodown").innerHTML = options;
    $("eeTo").innerHTML = options;
    const second = state.godowns.find((g) => !g.isDefault);
    if (second) $("eeTo").value = second.id;
  }

  // --- saving -------------------------------------------------------------------------------------
  function showError(text) {
    $("eeError").hidden = !text;
    $("eeError").textContent = text || "";
  }
  const serials = () => $("eeSerials").value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  function atOf() {
    const date = $("eeDate").value;
    return !date || date === erpFmt.indiaToday() ? undefined : `${date}T12:00:00+05:30`;
  }

  function bodyOf() {
    const p = product();
    const quantity = Number($("eeQty").value);
    const unit = $("eeUnit").value || undefined;
    const godownId = $("eeGodown").value;
    const batchNo = tracking() === "batch" ? $("eeBatch").value.trim() : undefined;
    const expiry = tracking() === "batch" && $("eeExpiry").value ? `${$("eeExpiry").value}T00:00:00+05:30` : undefined;
    const pieces = tracking() === "serial" ? serials() : [];
    const cost = $("eeCost").value === "" ? undefined : Math.round(Number($("eeCost").value) * 100);
    const common = { ...(atOf() && { at: atOf() }), note: $("eeNote").value.trim() };
    switch (state.type) {
      case "opening":
        return ["/erp/stock/opening", { productId: p.id, godownId, quantity, unit, unitCostPaise: cost, batchNo, expiry, serials: pieces.length ? pieces : undefined, ...common }];
      case "in":
      case "out":
        return ["/erp/stock/adjust", {
          direction: state.type, reason: $("eeReason").value, productId: p.id, godownId, quantity, unit,
          ...(state.type === "in" && { unitCostPaise: cost, expiry }), batchNo: batchNo || undefined, serials: pieces.length ? pieces : undefined, ...common,
        }];
      case "transfer":
        return ["/erp/stock/transfer", { fromGodownId: godownId, toGodownId: $("eeTo").value, lines: [{ productId: p.id, quantity, unit, batchNo: batchNo || undefined, serials: pieces.length ? pieces : undefined }], ...common }];
      default:
        return ["/erp/stock/count", { godownId, lines: [{ productId: p.id, counted: quantity, unit, batchNo: batchNo || undefined, expiry }], ...common }];
    }
  }

  async function save(another) {
    if (state.busy) return;
    if (!product()) return showError(t("erp.entry.pickProduct"));
    const value = Number($("eeQty").value);
    if ($("eeQty").value === "" || !(value > 0 || (state.type === "count" && value === 0))) return showError(t("erp.entry.needQuantity"));
    showError("");
    const [path, body] = bodyOf();
    state.busy = true;
    $("eeSave").disabled = true;
    $("eeAnother").disabled = true;
    try {
      const result = await crmApi(path, jsonRequest("POST", body));
      showToast(state.type === "count" && !result.changed ? t("erp.entry.countSame") : t("erp.entry.saved"), "success");
      if (state.onDone) await state.onDone(result);
      if (another) {
        const keep = product().id;
        $("eeQty").value = "";
        $("eeSerials").value = "";
        $("eeBatch").value = "";
        $("eeExpiry").value = "";
        $("eeNote").value = "";
        await choose(keep);
      } else {
        close();
      }
    } catch (error) {
      showError(apiErrorMessage(error, t("erp.entry.failed")));
    } finally {
      state.busy = false;
      $("eeSave").disabled = false;
      $("eeAnother").disabled = false;
    }
  }

  // --- opening and closing ------------------------------------------------------------------------
  let opener = null;
  async function open({ type = "in", productId = null, godownId = null, onDone = null } = {}) {
    if (!overlay) build();
    opener = document.activeElement;
    state.onDone = onDone;
    state.item = null;
    showError("");
    $("eeForm").reset();
    $("eePicked").hidden = true;
    $("eeHave").hidden = true;
    $("eeUnit").innerHTML = "";
    $("eeDate").value = erpFmt.indiaToday();
    $("eeDate").max = erpFmt.indiaToday();
    overlay.classList.add("open");
    try {
      await loadGodowns();
    } catch (error) {
      showError(apiErrorMessage(error, t("erp.entry.loadFailed")));
    }
    if (godownId) $("eeGodown").value = godownId;
    setType(type);
    if (productId) await choose(productId);
    else $("eeProduct").focus();
  }
  function close() {
    overlay?.classList.remove("open");
    if (opener?.focus) opener.focus();
  }
  return { open, close };
})();
