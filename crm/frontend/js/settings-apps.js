/**
 * settings-apps.js — Settings → Apps (D156; docs/SUITE_10_PHASES_PLAN.md; owners and admins): the
 * agreem360 products besides the CRM, with where each stands for this company — on (and how many
 * free days are left), ready to turn on, in early access (given by agreem360 to chosen companies)
 * or coming soon. Turning an app off hides it from everyone's menu; its data stays.
 * GET /suite, POST /suite/:id/on, POST /suite/:id/off.
 */
(function settingsApps() {
  if (!isOrgManager()) return leaveManagerTab("apps");
  const $ = (id) => document.getElementById(id);
  $("appsTab").style.display = "";
  let apps = [];
  let loaded = false;

  const fullName = (id) => (crmI18n.has(`lp.prod.${id}.full`) ? t(`lp.prod.${id}.full`) : "");
  const line = (id) => (crmI18n.has(`lp.prod.${id}.h1`) ? t(`lp.prod.${id}.h1`) : "");
  const badge = (cls, key) => `<span class="badge ${cls}">${escapeHtml(t(key))}</span>`;
  const freeText = (app) => {
    if (app.freeDaysLeft == null) return "";
    if (app.freeDaysLeft <= 0) return t("apps.freeOver");
    return t(`apps.freeLeft.${app.freeDaysLeft === 1 ? "one" : "many"}`, { n: app.freeDaysLeft });
  };

  function stateOf(app) {
    if (app.always) return badge("badge-success", "apps.always");
    if (app.on) return badge("badge-success", "apps.state.on");
    if (app.available) return badge("badge-info", "apps.state.available");
    if (app.status === "beta") return badge("badge-neutral", "apps.early");
    return badge("badge-neutral", "lp.prod.comingSoon");
  }

  function actionsOf(app) {
    if (app.always) return `<a class="btn btn-outline" href="${escapeHtml(app.home)}">${escapeHtml(t("apps.open"))}</a>`;
    if (app.on) {
      return `<a class="btn btn-primary" href="${escapeHtml(app.home)}">${escapeHtml(t("apps.open"))}</a>
        <button type="button" class="btn btn-outline" data-apps-off="${escapeHtml(app.id)}">${escapeHtml(t("apps.turnOff"))}</button>`;
    }
    if (app.available) return `<button type="button" class="btn btn-primary" data-apps-on="${escapeHtml(app.id)}">${escapeHtml(t("apps.turnOn"))}</button>`;
    return "";
  }

  function noteOf(app) {
    if (app.on) return [app.status === "beta" ? t("apps.earlyNote") : "", freeText(app)].filter(Boolean).join(" ");
    if (app.available) return t("apps.freeFirst");
    if (app.status === "beta") return t("apps.askEarly", { name: app.short });
    return "";
  }

  function rowHtml(app) {
    const note = noteOf(app);
    return `<li class="apps-row${!app.on && !app.available && !app.always ? " is-soon" : ""}" data-app-row="${escapeHtml(app.id)}">
      <span class="crm-apps__icon"><i class="fa-solid ${escapeHtml(app.icon)}" aria-hidden="true"></i></span>
      <div class="apps-row__body">
        <div class="apps-row__title"><b translate="no">${escapeHtml(app.short)}</b><span class="text-muted">${escapeHtml(fullName(app.id))}</span>${stateOf(app)}</div>
        ${line(app.id) ? `<p class="apps-row__line">${escapeHtml(line(app.id))}</p>` : ""}
        ${note ? `<p class="apps-row__note">${escapeHtml(note)}</p>` : ""}
      </div>
      <div class="apps-row__actions">${actionsOf(app)}</div>
    </li>`;
  }

  function render() {
    $("appsList").innerHTML = `<ul class="apps-list">${apps.map(rowHtml).join("")}</ul>`;
  }

  async function load() {
    try {
      apps = await crmApi("/suite");
      render();
    } catch (error) {
      $("appsList").innerHTML = `<p class="settings-hint">${escapeHtml(apiErrorMessage(error, t("apps.loadFailed")))}</p>`;
    }
  }

  async function change(button, id, on) {
    const app = apps.find((a) => a.id === id);
    if (!on && !window.confirm(t("apps.offConfirm", { name: app?.short || id }))) return;
    button.disabled = true;
    try {
      const updated = await crmApi(`/suite/${encodeURIComponent(id)}/${on ? "on" : "off"}`, { method: "POST" });
      apps = apps.map((a) => (a.id === id ? updated : a));
      render();
      showToast(on ? t("apps.turnedOn", { name: updated.short, days: updated.freeDaysLeft ?? 0 }) : t("apps.turnedOff", { name: updated.short }), "success");
      crmApps.forget();
      syncMembership(); // every page's menu learns the change
    } catch (error) {
      button.disabled = false;
      showToast(apiErrorMessage(error, t(on ? "apps.turnOnFailed" : "apps.turnOffFailed")), "error");
    }
  }

  $("appsList").addEventListener("click", (event) => {
    const on = event.target.closest("[data-apps-on]");
    const off = event.target.closest("[data-apps-off]");
    if (on) change(on, on.dataset.appsOn, true);
    else if (off) change(off, off.dataset.appsOff, false);
  });

  function loadOnce() {
    if (loaded) return;
    loaded = true;
    load();
  }
  document.querySelector('.settings-tab[data-panel="apps"]').addEventListener("click", loadOnce);
  if (document.querySelector('[data-settings-panel="apps"]').classList.contains("active")) loadOnce();
})();
