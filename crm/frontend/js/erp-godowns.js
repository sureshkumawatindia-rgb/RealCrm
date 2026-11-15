/**
 * erp-godowns.js — agreem360 ERP → Godowns (D157; docs/ERP.md): the places stock is kept, what is
 * in each and its value; a new godown, a changed one, the default (where orders take stock from and
 * new stock goes), archiving an empty one and bringing it back.
 * GET/POST /erp/godowns, PATCH /erp/godowns/:id, POST /erp/godowns/:id/archive.
 */
(function erpGodowns() {
  const $ = (id) => document.getElementById(id);
  const canEdit = isOrgManager() || (getCurrentMember() || {}).role !== "viewer";
  let godowns = [];
  let editing = null;

  function cardHtml(g) {
    return `<li class="erp-godown${g.active ? "" : " is-archived"}">
      <div class="erp-godown__head">
        <i class="fa-solid fa-warehouse" aria-hidden="true"></i>
        <div><b>${escapeHtml(g.name)}</b>${g.code ? ` <span class="badge badge-neutral" translate="no">${escapeHtml(g.code)}</span>` : ""}
          ${g.isDefault ? ` <span class="badge badge-success">${escapeHtml(t("erp.godown.default"))}</span>` : ""}${g.active ? "" : ` <span class="badge badge-neutral">${escapeHtml(t("erp.godown.archived"))}</span>`}
          ${g.address ? `<small class="erp-sub">${escapeHtml(g.address)}</small>` : ""}
        </div>
      </div>
      <p class="erp-godown__facts">${escapeHtml(t("erp.godown.facts", { n: g.products.toLocaleString("en-IN"), value: erpFmt.rupees(g.valuePaise) }))}</p>
      ${canEdit ? `<div class="erp-godown__actions">
        ${g.active ? `<button type="button" class="btn btn-outline btn-sm" data-edit="${escapeHtml(g.id)}">${escapeHtml(t("erp.godown.edit"))}</button>` : ""}
        ${g.active && !g.isDefault ? `<button type="button" class="btn btn-outline btn-sm" data-default="${escapeHtml(g.id)}">${escapeHtml(t("erp.godown.makeDefault"))}</button>
          <button type="button" class="btn btn-outline btn-sm" data-archive="${escapeHtml(g.id)}">${escapeHtml(t("erp.godown.archive"))}</button>` : ""}
        ${g.active ? "" : `<button type="button" class="btn btn-outline btn-sm" data-restore="${escapeHtml(g.id)}">${escapeHtml(t("erp.godown.restore"))}</button>`}
        <a class="btn btn-outline btn-sm" href="erp-stock.html?godown=${encodeURIComponent(g.id)}">${escapeHtml(t("erp.godown.seeStock"))}</a>
      </div>` : ""}
    </li>`;
  }

  async function load() {
    try {
      godowns = await crmApi("/erp/godowns");
      $("gdList").innerHTML = `<ul class="erp-godowns">${godowns.map(cardHtml).join("")}</ul>`;
    } catch (error) {
      $("gdList").innerHTML = `<p class="erp-empty">${escapeHtml(error.status === 403 ? t(error.code === "APP_OFF" ? "erp.off.title" : "erp.stock.noAccess") : apiErrorMessage(error, t("erp.loadFailed")))}</p>`;
    }
  }

  function openForm(godown = null) {
    editing = godown;
    $("gdFormTitle").textContent = t(godown ? "erp.godown.edit" : "erp.godown.add");
    $("gdName").value = godown?.name || "";
    $("gdCode").value = godown?.code || "";
    $("gdAddress").value = godown?.address || "";
    $("gdError").hidden = true;
    $("gdModal").classList.add("open");
    $("gdName").focus();
  }
  const closeForm = () => $("gdModal").classList.remove("open");

  async function act(path, body, done) {
    try {
      await crmApi(path, jsonRequest(body ? (path.endsWith("/archive") ? "POST" : "PATCH") : "POST", body || {}));
      showToast(t(done), "success");
      load();
    } catch (error) {
      showToast(apiErrorMessage(error, t("erp.godown.failed")), "error");
    }
  }

  $("gdForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = { name: $("gdName").value.trim(), code: $("gdCode").value.trim(), address: $("gdAddress").value.trim() };
    if (!body.name) {
      $("gdError").hidden = false;
      $("gdError").textContent = t("erp.godown.nameNeeded");
      return;
    }
    try {
      await crmApi(editing ? `/erp/godowns/${encodeURIComponent(editing.id)}` : "/erp/godowns", jsonRequest(editing ? "PATCH" : "POST", body));
      closeForm();
      showToast(t(editing ? "erp.godown.saved" : "erp.godown.added", { name: body.name }), "success");
      load();
    } catch (error) {
      $("gdError").hidden = false;
      $("gdError").textContent = apiErrorMessage(error, t("erp.godown.failed"));
    }
  });
  $("gdAdd").addEventListener("click", () => openForm());
  $("gdCancel").addEventListener("click", closeForm);
  $("gdModal").addEventListener("click", (event) => {
    if (event.target === $("gdModal")) closeForm();
  });
  $("gdModal").addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeForm();
  });
  $("gdList").addEventListener("click", (event) => {
    const find = (attr) => godowns.find((g) => String(g.id) === event.target.closest(`[${attr}]`)?.getAttribute(attr));
    if (event.target.closest("[data-edit]")) openForm(find("data-edit"));
    else if (event.target.closest("[data-default]")) act(`/erp/godowns/${encodeURIComponent(find("data-default").id)}`, { isDefault: true }, "erp.godown.defaultDone");
    else if (event.target.closest("[data-restore]")) act(`/erp/godowns/${encodeURIComponent(find("data-restore").id)}`, { active: true }, "erp.godown.restored");
    else if (event.target.closest("[data-archive]")) {
      const godown = find("data-archive");
      if (window.confirm(t("erp.godown.archiveConfirm", { name: godown.name }))) act(`/erp/godowns/${encodeURIComponent(godown.id)}/archive`, null, "erp.godown.archivedDone");
    }
  });
  if (!canEdit) $("gdAdd").hidden = true;
  load();
})();
