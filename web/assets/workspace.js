const telegram = window.Telegram?.WebApp;
const screen = document.getElementById("screen");
const tabs = document.getElementById("tabs");
const feedback = document.getElementById("feedback");
const query = new URLSearchParams(location.search);
const state = {
  tenantId: query.get("t") || query.get("tenantId"),
  overview: null, accounts: [], campaigns: [], audience: [],
  campaignFilter: "all", activityFilter: "all", groupFilter: "all",
  search: "", visible: 30, login: null, busy: false,
};

const icons = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  campaigns: '<path d="M3 9v6h4l11 4V5L7 9zm4 6 2 5m12-10v4"/>',
  accounts: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2"/>',
  groups: '<path d="M21 11a6 6 0 0 1-6 6h-1l-4 3v-3a6 6 0 0 1-2-11"/><path d="M17 8a6 6 0 0 0-6-5H8a6 6 0 0 0-6 6v6l4-3h5a6 6 0 0 0 6-4z"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  edit: '<path d="M4 20h4l11-11-4-4L4 16zm9-13 4 4"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 8a7 7 0 0 1 12-2l2 3M4 15l2 3a7 7 0 0 0 12-2"/>',
  chat: '<path d="m3 11 18-7-5 16-5-5zm8 4 5-5"/>',
};
const icon = (name, css = "") => `<svg class="${css}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const html = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const enc = encodeURIComponent;
const number = (value) => Number(value).toLocaleString();
const compactNumber = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const date = (value) => value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const route = () => (location.hash.slice(1) || "home").split("/");
const account = (id) => state.accounts.find((item) => item.accountId === id);
const activeAccounts = () => state.accounts.filter((item) => item.status === "active");
const accountName = (item) => item?.displayName || item?.phone || "Telegram account";
const accountStatus = (status) => ({ active: "Connected", limit_paused: "Paused by plan", connecting: "Login in progress", logged_out: "Disconnected" })[status] || "Unavailable";
const planName = () => ({ free: "Free", starter: "Starter", pro: "Pro", business: "Business" })[state.overview?.tierCode] || "Plan";
const paidPlan = () => ["pro", "business"].includes(state.overview?.tierCode);
const interval = (seconds) => seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} sec` : `${seconds / 60} min`;
const countText = (count) => `${number(count)} ${count === 1 ? "destination" : "destinations"}`;

function button(label, options = {}) {
  const { to, action, value, style = "secondary", glyph, disabled } = options;
  return `<button type="button" class="action ${style}" ${to ? `data-go="${html(to)}"` : `data-action="${html(action)}"`}
    ${value !== undefined ? `data-value="${html(value)}"` : ""} ${disabled ? "disabled" : ""}>${glyph ? icon(glyph) : ""}${html(label)}</button>`;
}
const back = (label, to) => `<button type="button" class="back" data-go="${html(to)}">${icon("left")}${html(label)}</button>`;
const heading = (title, action = "") => `<div class="page-head"><h1>${html(title)}</h1>${action}</div>`;
const refresh = `<button type="button" class="icon-button" data-action="refresh" aria-label="Refresh">${icon("refresh")}</button>`;
const empty = (title, detail, action = "") => `<div class="card empty"><strong>${html(title)}</strong>${detail ? `<p class="hint">${html(detail)}</p>` : ""}${action}</div>`;
const section = (title, content) => `<section><div class="section-head"><h2>${html(title)}</h2></div>${content}</section>`;
const badge = (label, tone = "") => `<span class="tag ${tone}">${html(label)}</span>`;
const notice = (text) => `<p class="notice">${html(text)}</p>`;

function row(label, detail, to, glyph, trailing = "", action = "") {
  const copy = `${glyph ? icon(glyph) : ""}<span class="row-copy"><strong>${html(label)}</strong>${detail ? `<small>${html(detail)}</small>` : ""}</span>${trailing}`;
  if (!to && !action) return `<div class="row">${copy}</div>`;
  return `<button type="button" class="row" ${to ? `data-go="${html(to)}"` : `data-action="${html(action)}"`}>${copy}${icon("right", "chevron")}</button>`;
}
const group = (rows) => `<div class="group">${rows.join("")}</div>`;
const metric = (label, value) => `<div><dt>${html(label)}</dt><dd>${html(value)}</dd></div>`;
const search = (label) => `<label class="search">${icon("search")}<span class="visually-hidden">${html(label)}</span><input type="search" id="search" placeholder="${html(label)}" value="${html(state.search)}"></label>`;
const matches = (...values) => values.some((value) => String(value ?? "").toLowerCase().includes(state.search.trim().toLowerCase()));
function segments(name, value, choices) {
  return `<div class="segments" role="group" aria-label="${html(name)}">${choices.map(([key, label]) =>
    `<button type="button" data-action="filter" data-value="${key}" aria-pressed="${value === key}">${label}</button>`).join("")}</div>`;
}

function theme() {
  const root = document.documentElement;
  const dark = telegram?.colorScheme ? telegram.colorScheme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.scheme = dark ? "dark" : "light";
  const color = getComputedStyle(root).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]').content = color;
  if (telegram?.isVersionAtLeast?.("6.9")) telegram.setHeaderColor?.(color);
  if (telegram?.isVersionAtLeast?.("6.1")) telegram.setBackgroundColor?.(color);
  if (telegram?.isVersionAtLeast?.("7.10")) telegram.setBottomBarColor?.(color);
}
function syncHostLayout() {
  const root = document.documentElement;
  root.classList.toggle("telegram-fullscreen", Boolean(telegram?.isFullscreen));
  for (const side of ["top", "bottom", "left", "right"]) {
    for (const [kind, insets] of [["device", telegram?.safeAreaInset], ["content", telegram?.contentSafeAreaInset]]) {
      if (Number.isFinite(insets?.[side])) root.style.setProperty(`--${kind}-${side}`, `${Math.max(0, insets[side])}px`);
    }
  }
}
syncHostLayout();
for (const event of ["safeAreaChanged", "contentSafeAreaChanged", "fullscreenChanged"]) telegram?.onEvent?.(event, syncHostLayout);
theme();
telegram?.onEvent?.("themeChanged", theme);
telegram?.ready?.();
telegram?.expand?.();

async function request(path, method = "GET", payload) {
  const response = await fetch(path, {
    method, headers: { "X-Telegram-Init-Data": telegram?.initData || "", ...(payload ? { "Content-Type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const result = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Couldn’t reach IOAds. Try again.");
    error.status = response.status;
    throw error;
  }
  return result;
}
const api = (path, method, payload) => request(`/api/tenants/${enc(state.tenantId)}${path}`, method, payload);
const data = async (...args) => (await api(...args)).data;
const campaignPath = (id) => `/campaigns/${enc(id)}`;
const accountPath = (id) => `/accounts/${enc(id)}`;
const groupPath = (accountId, chatId) => `/groups/${enc(accountId)}/${enc(chatId)}`;
async function refreshState() {
  [state.overview, state.accounts, state.campaigns, state.audience] = await Promise.all([
    data("/overview"), data("/accounts"), data("/campaigns"), data("/audience"),
  ]);

}
function showFeedback(message, error = false) {
  feedback.textContent = message || "";
  feedback.hidden = !message;
  feedback.classList.toggle("error", error);
  feedback.classList.remove("success");
  if (message && !error) requestAnimationFrame(() => feedback.classList.add("success"));
  feedback.setAttribute("role", error ? "alert" : "status");
}
function errorMessage(error) {
  const value = String(error.message || "");
  if (error.status === 401) return "Your Telegram session expired or couldn’t be verified. Close this window and reopen IOAds from your bot.";
  if (/CODE_INVALID/.test(value)) return "That code didn’t match. Check the code from Telegram and try again.";
  if (/PHONE_CODE_EXPIRED|login code was not requested/.test(value)) return "This code expired. Cancel this login and request a new code.";
  if (/PASSWORD_HASH_INVALID/.test(value)) return "That two-step verification password didn’t match.";
  if (/PHONE_NUMBER_INVALID/.test(value)) return "Check the phone number and include the country code.";
  if (/EMAIL_LOGIN_REQUIRED/.test(value)) return "Telegram requires you to set up a login email for this account. Complete setup in Telegram and try again.";
  if (/PHONE_CODE_OFFICIAL_APP_REQUIRED/.test(value)) return "Telegram requires its official mobile app for this login. Sign in there first.";
  if (/FLOOD_WAIT/.test(value)) return "Telegram is limiting requests. Wait a little before trying again.";
  if (/SESSION_ENCRYPTION_KEY/.test(value)) return "Account login is unavailable. Try again later.";
  if (value === "Failed to fetch") return "You’re offline or IOAds is unavailable. Try again when connected.";
  return value || "Something went wrong. Try again.";
}

async function go(to, replace = false) {
  if (state.login && !to.startsWith("login")) {
    showFeedback("Finish or cancel this account login before leaving.", true);
    return;
  }
  if (document.querySelector("dialog[open]") || (route().join("/") === to && !replace)) return;
  if (hasSelectionChanges() && !await confirmAction("Discard group changes?", "Your edits to this account’s selection haven’t been saved.", "Discard changes", true)) return;
  if (hasFormChanges() && !await confirmAction("Discard edits?", "The changes on this screen haven’t been saved.", "Discard edits", true)) return;
  state.search = "";
  state.visible = 30;
  state.groupFilter = "all";
  showFeedback("");
  history[replace ? "replaceState" : "pushState"](null, "", `#${to}`);
  window.scrollTo(0, 0);
  await render(true);
}
function shellNavigation() {
  const [page, id] = route();
  const current = { campaign: "campaigns", create: "campaigns", targeting: "campaigns", edit: "campaigns", timing: "campaigns", login: "accounts", account: "accounts", group: "groups" }[page] || page;
  const labels = [["home", "Home"], ["campaigns", "Campaigns"], ["accounts", "Accounts"], ["groups", "Groups"], ["activity", "Activity"]];
  const parent = { campaign: "campaigns", create: "campaigns", targeting: `campaign/${id}`, edit: `campaign/${id}`, timing: `campaign/${id}`, account: "accounts", group: `groups/${id}`, activity: id ? `campaign/${id}` : null, login: state.login ? null : id ? `account/${id}` : "accounts", plan: "home" }[page];
  tabs.hidden = false;
  tabs.innerHTML = `<div class="rail-brand">${icon("campaigns")}<strong>IOAds</strong></div><div class="tab-inner">${labels.map(([key, label]) =>
    `<button type="button" data-go="${key}" ${current === key ? 'aria-current="page"' : ""}><span class="tab-icon">${icon(key)}</span><span>${label}</span></button>`).join("")}</div><button type="button" class="rail-plan" data-go="plan">${icon("clock")}<span>${planName()} plan</span></button>`;
  telegram?.BackButton?.offClick?.(hostBack);
  if (parent) {
    telegram?.BackButton?.onClick?.(hostBack);
    telegram?.BackButton?.show?.();
  } else telegram?.BackButton?.hide?.();
}
function hostBack() {
  const dialog = document.querySelector("dialog[open]");
  if (dialog) { dialog.close(); return; }
  if (state.busy) return;
  const [page, id] = route();
  go(({ targeting: `campaign/${id}`, edit: `campaign/${id}`, timing: `campaign/${id}`, group: `groups/${id}`, campaign: "campaigns", create: "campaigns", account: "accounts", activity: id ? `campaign/${id}` : "home", login: id ? `account/${id}` : "accounts", plan: "home" })[page] || "home");
}

function totals(id) {
  const rows = state.audience.filter((item) => item.campaignId === id);
  return { selected: rows.reduce((sum, item) => sum + item.selected, 0), ready: rows.reduce((sum, item) => sum + item.ready, 0), premium: rows.filter((item) => item.premiumRequired) };
}
function campaignStatus(item, audience) {
  if (item.status === "scheduled") return audience.ready ? badge("Scheduled", "good") : badge("No ready groups", "warn");
  return ({ draft: badge("Draft"), paused: badge("Paused", "warn"), cancelled: badge("Stopped") })[item.status] || badge(item.status);
}
function campaignRow(item, upcoming = false) {
  const audience = totals(item.id);
  const summary = `${countText(audience.selected)} · every ${interval(item.intervalSeconds)}`;
  if (upcoming && item.nextRunAt && audience.ready) {
    const due = new Date(item.nextRunAt) <= new Date();
    return `<button type="button" class="row scheduled-row" data-go="campaign/${item.id}">
      <time class="run-time" datetime="${html(item.nextRunAt)}">${html(due ? "Due now" : date(item.nextRunAt))}</time>
      <span class="row-copy"><strong>${html(item.name)}</strong><small>${html(summary)}</small></span>${icon("right", "chevron")}
    </button>`;
  }
  return row(item.name, summary, `campaign/${item.id}`, "", campaignStatus(item, audience));
}
function canCreate() {
  return activeAccounts().length && state.campaigns.filter((item) => item.status !== "cancelled").length < state.overview.limits.campaigns;
}
function deliveryChart(days) {
  if (!days?.length) return "";
  const peak = Math.max(1, ...days.map((day) => day.sent));
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });
  return `<figure class="delivery-chart">
    <figcaption>Last 7 days <small>UTC</small></figcaption>
    <ul aria-label="Successful sends by day">${days.map(({ day, sent }, i) => {
      const label = weekday.format(new Date(day));
      return `<li class="${i === days.length - 1 ? "today" : ""}" aria-label="${html(label)}, ${number(sent)} sent">
        <span class="bar-track" aria-hidden="true"><span class="bar-value" title="${number(sent)} sent">${compactNumber.format(sent)}</span><span class="bar" style="--weight:${sent / peak}"></span></span>
        <small aria-hidden="true">${html(label)}</small></li>`;
    }).join("")}</ul>
  </figure>`;
}
function home() {
  const { sentToday, limits, enabledGroups, state: workspaceState, runtime, deliveryDays } = state.overview;
  const scheduled = state.campaigns.filter((item) => item.status === "scheduled")
    .sort((left, right) => (left.nextRunAt || "~").localeCompare(right.nextRunAt || "~"));
  const draft = state.campaigns.find((item) => item.status === "draft");
  const prior = state.accounts.find((item) => item.phone);
  const setup = !activeAccounts().length
    ? button(prior ? "Reconnect sender" : "Connect a sender", { to: prior ? `account/${enc(prior.accountId)}` : "login", glyph: "plus", style: "primary" })
    : "";
  const create = canCreate() ? button("New campaign", { to: "create", glyph: "plus", style: "primary" }) : "";
  const active = workspaceState === "active" && runtime === "service";
  const action = setup || create;
  return `<div class="page-head overview-head"><h1>Overview</h1><div class="header-actions">${action}${refresh}</div></div>` +
    (!active ? notice("This workspace is inactive. Scheduled delivery is paused.") : "") +
    `<div class="home-grid">
      <section class="schedule-panel">
        <div class="section-head"><h2>Sending schedule</h2><button type="button" class="text" data-go="campaigns">Campaigns ${icon("right")}</button></div>
        ${scheduled.length ? group(scheduled.slice(0, 5).map((item) => campaignRow(item, active))) : empty("Nothing scheduled", activeAccounts().length ? "Choose a campaign and review its destinations to start sending." : "Connect the Telegram account that will send your posts.")}
        ${draft ? `<div class="draft-row">${row(draft.name, "Continue draft", `campaign/${draft.id}`, "edit")}</div>` : ""}
      </section>
      <section class="delivery-panel">
        <div class="section-head"><h2>Deliveries</h2><button type="button" class="text" data-go="activity">Activity ${icon("right")}</button></div>
        <div class="daily-total"><strong>${number(sentToday)}</strong><span>sent today <small>of ${number(limits.dailyMessages)} daily</small></span></div>
        ${deliveryChart(deliveryDays)}
      </section>
    </div>
    <div class="workspace-links">
      ${row("Connected senders", `${number(activeAccounts().length)} of ${number(limits.accounts)}`, "accounts", "accounts")}
      ${row("Enabled groups", number(enabledGroups), "groups", "groups")}
      <div class="plan-link phone-only">${row("Plan & limits", planName(), "plan", "clock")}</div>
    </div>`;
}
function campaignList() {
  const filters = [["all", "All"], ["scheduled", "Scheduled"], ["draft", "Drafts"], ["paused", "Paused"], ["cancelled", "Stopped"]];
  const full = state.campaigns.filter((item) => item.status !== "cancelled").length >= state.overview.limits.campaigns;
  return heading("Campaigns", `<div class="header-actions">${canCreate() ? button("New campaign", { to: "create", glyph: "plus", style: "primary" }) : ""}${refresh}</div>`) +
    (!activeAccounts().length ? notice("Connect a sender account before creating a campaign.") : "") +
    (full ? `<p class="hint">${state.overview.limits.campaigns} campaign slots in use. Stopped campaigns don’t use a slot.</p>` : "") +
    (state.campaigns.length ? `<div class="list-tools">${search("Find a campaign")}${segments("Campaign status", state.campaignFilter, filters)}</div>` + '<div id="results"></div>' :
      empty("No campaigns yet", "Start with a draft. Choose where and when it sends before you start it.", !activeAccounts().length ? button("Connect account", { to: "login" }) : ""));
}
function campaignResults() {
  const items = state.campaigns.filter((item) => (state.campaignFilter === "all" || item.status === state.campaignFilter) && matches(item.name));
  return items.length ? group(items.slice(0, state.visible).map((item) => campaignRow(item))) + more(items.length) : empty("No matching campaigns", "Change the status filter or search.");
}
function botLink(label, start) {
  const username = state.overview.botUsername;
  if (!username || !/^[a-z0-9_]+$/i.test(username)) return "";
  return `<a class="action secondary" href="https://t.me/${username}?start=${enc(start)}" data-telegram-link>${icon("chat")}${html(label)}</a>`;
}
function preview(message = "", note = "") {
  return `<section class="preview">
    <div class="section-head"><h2>Post preview</h2><small data-character-count>${message ? number(message.length) + " / 4,096" : ""}</small></div>
    <div class="preview-stage"><p class="post" data-post-preview>${html(message || "Your post will appear here.")}</p></div>
    ${note ? `<p class="hint preview-note">${html(note)}</p>` : ""}
  </section>`;
}
function composeField(label, message = "", required = false) {
  return `<div class="compose-field">
    <div class="split"><label for="compose-message" class="field">${html(label)}</label>
      <button type="button" class="text" data-compose-toggle aria-pressed="false" aria-controls="compose-preview">Preview</button>
    </div>
    <textarea id="compose-message" name="message" maxlength="4096" data-compose placeholder="Write your post…" ${required ? "required" : ""}>${html(message)}</textarea>
    <div id="compose-preview" class="preview-stage" hidden>
      <p class="post" data-post-preview>${html(message || "Your post will appear here.")}</p>
      <small data-character-count>${number(message.length)} / 4,096</small>
    </div>
  </div>`;
}
function newCampaign() {
  const accounts = activeAccounts();
  if (!accounts.length) return back("Campaigns", "campaigns") + heading("New campaign") + empty("Connect a sender first", "", button("Connect account", { to: "login" }));
  return back("Campaigns", "campaigns") + heading("New campaign") + `<div class="composer">
    <form class="form-panel stack" data-form="create">
      <label class="field">Campaign name<input name="name" maxlength="120" placeholder="e.g. Weekend offer" required></label>
      ${composeField("Post text", "", true)}
      <div class="field-grid">
        ${accountSelect(accounts, accounts[0].accountId, "First sender", "senderAccountId")}
        ${frequencyField(3600)}
      </div>
      <button class="action primary" type="submit">Save draft & choose groups ${icon("right")}</button>
      ${botLink("Import a Telegram post", "campaign")}
    </form>
    ${preview()}
  </div>`;
}
function frequencyField(seconds) {
  return `<label class="field">Frequency in minutes<input type="number" name="minutes" min="5" max="60" step="any" value="${seconds / 60}" required></label>`;
}
function accountSelect(accounts, selected, label, name, action = "") {
  return `<label class="field">${label}<select name="${name}" ${action ? `data-change="${action}"` : ""}>${accounts.map((item) =>
    `<option value="${html(item.accountId)}" ${item.accountId === selected ? "selected" : ""}>${html(accountName(item))}${item.displayName && item.phone ? ` · ${html(item.phone)}` : ""}</option>`).join("")}</select></label>`;
}
function campaignDetail(item, review) {
  const audience = totals(item.id);
  const running = item.status === "scheduled";
  const issue = review.postingIssue;
  const targetRoute = `targeting/${item.id}`;
  const usable = state.overview.state === "active" && state.overview.runtime === "service";
  const action = item.status === "paused" ? "Resume" : item.status === "cancelled" ? "Restart" : "Start campaign";
  const premiumNames = audience.premium.map((sender) => accountName(account(sender.accountId))).join(", ");
  const hostedPost = item.contentKind === "media" || item.contentKind === "rich";
  const forwardOption = item.keepForwardOrigin || (item.forwardMessageId && paidPlan())
    ? button(item.keepForwardOrigin ? "Remove “Forwarded from”" : "Keep “Forwarded from”", {
      action: "forward-origin", value: item.keepForwardOrigin ? "off" : "on",
    }) : "";
  const launch = running ? button("Pause", { action: "pause" })
    : audience.ready > 0 && !issue && usable ? button(action, { action: "schedule", style: "primary", value: action })
    : !audience.selected ? button("Choose groups", { to: targetRoute, style: "primary" }) : "";
  return back("Campaigns", "campaigns") + heading(item.name, `<div class="header-actions">${launch}${refresh}</div>`) +
    (issue ? notice(issue) : "") +
    (!usable ? notice("This workspace is inactive. Activate it before starting a campaign.") : "") +
    (premiumNames ? notice(`${premiumNames} needs Telegram Premium to send this post with its custom emoji.`) + button("Retry blocked senders", { action: "retry-senders" }) : "") +
    (review.previousPremiumError ? notice("Some destinations may have been switched off after a custom emoji failure. Select them again in Destinations.") : "") +
    (audience.selected > audience.ready && !premiumNames ? notice("Some destinations are unavailable. Check their sender connection and group permissions.") : "") +
    `<div class="campaign-grid">
      <section class="campaign-control">
        <div class="section-head"><h2>Delivery</h2>${campaignStatus(item, audience)}</div>
        <dl class="delivery-summary">${metric("Ready to send", `${number(audience.ready)} / ${number(audience.selected)}`)}
          ${metric("Next round", running && audience.ready && usable && item.nextRunAt ? date(item.nextRunAt) : "—")}</dl>
        ${group([
          row("Destinations", countText(audience.selected) + " selected", targetRoute, "groups"),
          row("Frequency & limits", `Every ${interval(item.intervalSeconds)}`, `timing/${item.id}`, "clock"),
          row("Delivery history", "", `activity/${item.id}`, "activity"),
        ])}
      </section>
      <div class="campaign-post">
        ${preview(item.message, hostedPost ? "Text preview of the saved Telegram post." : "")}
        ${forwardOption}
        ${button("Edit post", { to: `edit/${item.id}`, glyph: "edit" })}
      </div>
    </div>
    <details class="management"><summary>Manage campaign</summary>
      ${item.status === "cancelled" || item.status === "draft" ? button("Delete campaign", { action: "delete-campaign", style: "danger" })
        : button("Stop campaign", { action: "cancel", style: "danger" })}
    </details>`;
}
function campaignTiming(item) {
  return back("Campaign", `campaign/${item.id}`) + heading("Frequency & limits") +
    `<form class="form-panel stack" data-form="timing">
      ${frequencyField(item.intervalSeconds)}
      <p class="hint">Rounds run every 5–60 minutes. Individual deliveries may be delayed by limits and cooldowns.</p>
      <label class="field">Campaign daily send limit<input type="number" name="dailyLimit" min="0" max="1000000" value="${item.dailyLimit}" required></label>
      <div class="field-grid">
        <label class="field">Sender cooldown (sec)<input type="number" name="accountCooldownSeconds" min="0" max="31536000" value="${item.accountCooldownSeconds}" required></label>
        <label class="field">Group cooldown (sec)<input type="number" name="groupCooldownSeconds" min="0" max="31536000" value="${item.groupCooldownSeconds}" required></label>
      </div>
      <p class="hint">Use 0 for no extra campaign limit or cooldown.</p>
      <button class="action primary" type="submit">Save delivery settings</button>
    </form>`;
}
function campaignEdit(item) {
  const formatted = item.contentKind === "media" || item.contentKind === "rich" || item.messageEntities !== "[]" || !!item.sourceMessageId || !!item.richContent || !!item.richMessage || !!item.inlineOptions && item.inlineOptions !== "{}";
  return back("Campaign", `campaign/${item.id}`) + heading("Edit post") +
    `<div class="composer">
      <form class="form-panel stack" data-form="edit">
        <label class="field">Campaign name<input name="name" maxlength="120" value="${html(item.name)}" required></label>
        ${composeField(formatted ? "Replace with plain text (optional)" : "Post text", formatted ? "" : item.message, !formatted)}
        ${formatted ? '<p class="hint">Leave the post field empty to keep the saved Telegram post.</p>' : ""}
        <button class="action primary" type="submit">Save changes</button>
        ${botLink("Replace from Telegram", `edit_${item.id}`)}
      </form>
      ${preview(formatted ? "" : item.message, formatted ? "Preview of the plain-text replacement." : "")}
    </div>`;
}
function more(total) {
  return total > state.visible ? `<div class="panel">${button("Show more", { action: "more" })}</div>` : "";
}
function membership(targets, accountId) {
  return new Set(targets.filter((target) => target.accountId === accountId && target.enabled).map((target) => target.chatId));
}
function selectionChanges(picker = context.picker) {
  if (!picker) return { add: [], remove: [] };
  return {
    add: [...picker.selected].filter((id) => !picker.saved.has(id)),
    remove: [...picker.saved].filter((id) => !picker.selected.has(id)),
  };
}
function hasSelectionChanges() {
  const { add, remove } = selectionChanges();
  return add.length + remove.length > 0;
}
function pickerStatus({ item, picker }) {
  const { add, remove } = selectionChanges(picker);
  const pending = add.length + remove.length;
  return `<div class="selection-bar">
    <div><strong>${countText(picker.selected.size)} selected</strong><small>${pending ? `${pending} unsaved ${pending === 1 ? "change" : "changes"}` : "For this sender"}</small></div>
    ${pending ? button("Save selection", { action: "save-selection", style: "primary" })
      : button("Review campaign", { to: `campaign/${item.id}`, glyph: "check" })}
  </div>`;
}
function groupDirectory(directory) {
  const { item, selectedAccount, groups, targets } = directory;
  const backLink = item ? back("Campaign", `campaign/${item.id}`) : "";
  if (!selectedAccount) return backLink + heading(item ? "Destinations" : "Groups") + empty("Connect a sender first", "Groups are loaded from a connected Telegram account.", button("Connect account", { to: "login", style: "primary" }));
  const available = item ? state.accounts.filter((sender) => sender.status === "active" || targets.some((target) => target.accountId === sender.accountId && target.enabled)) : activeAccounts();
  return backLink +
    heading(item ? "Destinations" : "Groups", button("Sync groups", { action: "sync", glyph: "refresh", disabled: selectedAccount.status !== "active" })) +
    `<div class="directory-tools">${accountSelect(available, selectedAccount.accountId, "Sender account", "accountId", "group-account")}
      ${groups.length ? search("Find a group") : ""}
    </div>` +
    (selectedAccount.status !== "active" ? notice("Reconnect this account to add destinations. You can still remove saved selections.") : "") +
    (groups.length ? `<div class="directory-actions">
      ${segments("Group filter", state.groupFilter, [["all", "All"], ["selected", item ? "Selected" : "Enabled"], ["off", item ? "Unselected" : "Disabled"]])}
      ${item ? `<div class="controls">${button("Select matches", { action: "select-matches", disabled: selectedAccount.status !== "active" })}${button("Clear matches", { action: "clear-matches" })}</div>` : ""}
    </div><div id="results"></div>` : empty("No groups loaded", "Sync to list the groups this account already belongs to.")) +
    (item ? `<div id="picker-status">${pickerStatus(directory)}</div>` : "");
}
function matchingGroups({ item, groups, picker }) {
  return groups.filter((entry) => {
    const selected = item ? picker.selected.has(entry.chatId) : entry.enabled;
    return matches(entry.title, entry.username) && (state.groupFilter === "all" || (state.groupFilter === "selected" ? selected : !selected));
  });
}
function groupResults(directory) {
  const { item, selectedAccount, picker } = directory;
  if (!selectedAccount) return "";
  const shown = matchingGroups(directory);
  if (!shown.length) return empty("No matching groups", "Change the filter or search.");
  return group(shown.slice(0, state.visible).map((entry) => item
    ? `<label class="row pick-row"><input type="checkbox" data-change="target" value="${html(entry.chatId)}" ${picker.selected.has(entry.chatId) ? "checked" : ""}
        ${selectedAccount.status !== "active" && !picker.saved.has(entry.chatId) ? "disabled" : ""}><span class="row-copy"><strong>${html(entry.title)}</strong>
        ${entry.username ? `<small>@${html(entry.username)}</small>` : ""}</span>
        ${!entry.enabled ? badge("Posting off") : ""}</label>`
    : row(entry.title, entry.username ? "@" + entry.username : "", `group/${enc(selectedAccount.accountId)}/${enc(entry.chatId)}`, "groups", badge(entry.enabled ? "Enabled" : "Disabled", entry.enabled ? "good" : "")))) + more(shown.length);
}
function updatePicker() {
  document.getElementById("picker-status").innerHTML = pickerStatus(context);
  syncClosingConfirmation();
}
function groupDetail(entry, sender) {
  return back("Groups", `groups/${enc(sender.accountId)}`) + heading(entry.title) +
    `<div class="group">
      ${row("Sender account", accountName(sender), `account/${enc(sender.accountId)}`, "accounts")}
      <div class="row"><div class="row-copy"><strong>Group posting</strong><small>${entry.enabled ? "Enabled" : "Off"}</small></div>
        ${button(entry.enabled ? "Disable posting" : "Enable posting", { action: "toggle-group", value: entry.enabled ? "off" : "on", style: entry.enabled ? "danger" : "primary" })}
      </div>
    </div>` +
    (paidPlan() ? section("Custom group message", `<form class="form-panel stack" data-form="override">
      <label class="field">Message<textarea name="message" maxlength="4096" placeholder="Use the campaign post"${sender.status !== "active" ? " disabled" : ""}>${html(entry.messageOverride || "")}</textarea></label>
      <p class="hint">This message replaces the campaign post for this account and group. Clear it to use the campaign post again.</p>
      <button class="action primary" type="submit" ${sender.status !== "active" ? "disabled" : ""}>Save message</button>
    </form>`) : "");
}
function accountList() {
  const slots = state.overview.limits.accounts;
  const occupied = state.accounts.filter((entry) => ["active", "connecting"].includes(entry.status)).length;
  return heading("Accounts", `<div class="header-actions">${occupied < slots ? button("Connect account", { to: "login", glyph: "plus", style: "primary" }) : ""}${refresh}</div>`) +
    `<p class="hint">${activeAccounts().length} connected · ${slots} plan slots</p>` +
    (state.accounts.length ? group(state.accounts.map((entry) => row(accountName(entry), entry.displayName ? entry.phone : "",
      `account/${enc(entry.accountId)}`, "accounts", badge(accountStatus(entry.status), entry.status === "active" ? "good" : "warn"))))
      : empty("No connected accounts", "Connect a separate Telegram account to send campaigns."));
}
function accountDetail(item, restorable) {
  const id = enc(item.accountId);
  return back("Accounts", "accounts") + heading(accountName(item)) +
    `<div class="account-meta">${badge(accountStatus(item.status), item.status === "active" ? "good" : "warn")}
      ${item.displayName && item.phone ? `<small>${html(item.phone)}</small>` : ""}
    </div>` +
    (item.status === "active" ? group([row("Manage groups", "", `groups/${id}`, "groups")]) : "") +
    `<div class="actions-inline">
      ${restorable ? button("Restore saved session", { action: "restore", style: "primary" }) : ""}
      ${item.status === "logged_out" && item.phone ? button("Reconnect with a code", { to: `login/${id}`, style: restorable ? "secondary" : "primary" }) : ""}
      ${item.status === "connecting" ? button("Cancel pending login", { action: "cancel-pending-login" }) : ""}
      ${["active", "limit_paused"].includes(item.status) ? button("Disconnect account", { action: "disconnect", style: "danger" }) : ""}
      ${item.status === "logged_out" ? button("Remove account", { action: "remove-account", style: "danger" }) : ""}
    </div>`;
}
function loginPage(item) {
  const login = state.login;
  const step = login?.step || "phone";
  const codeUnavailable = step === "code" && login.codeUnavailable;
  const title = { phone: item ? "Reconnect account" : "Connect account", code: codeUnavailable ? "Code unavailable" : "Enter Telegram code", password: "Two-step verification" }[step];
  const field = step === "phone" ? `<label class="field">Phone number<input name="phone" type="tel" autocomplete="tel" value="${html(item?.phone || "")}" placeholder="+1 555 0100" required></label>
    <p class="hint">Use a separate Telegram account with its country code. Telegram chooses where to deliver the code.</p>`
    : step === "code" ? `<p class="hint">${html(login.deliveryHint || "Check the sender account for the login code.")}</p>
      ${codeUnavailable ? "" : '<label class="field">Login code<input name="code" autocomplete="one-time-code" maxlength="128" required></label>'}`
    : '<label class="field">Telegram password<input name="password" type="password" autocomplete="current-password" required></label><p class="hint">This sender has two-step verification enabled.</p>';
  return (!login ? back("Accounts", item ? `account/${enc(item.accountId)}` : "accounts") : "") + heading(title) +
    `<form class="form-panel stack" data-form="login">${field}
      ${codeUnavailable ? "" : `<button class="action primary" type="submit">${step === "phone" ? "Request login code" : "Verify & connect"}</button>`}
      ${step === "phone" && state.overview?.backupPhoneLogin ? '<button class="action secondary" type="submit" value="backup">Request code with backup client</button>' : ""}
      ${step === "code" && login.resendAt !== undefined ? button("Request another code", { action: "resend-login", style: codeUnavailable ? "primary" : "secondary" }) : ""}
      ${login ? button("Cancel login", { action: "cancel-login" }) : ""}
    </form>`;
}
function logEntry(item) {
  const label = { sent: "Sent", failed: "Failed", pending: "Queued", claimed: "Sending", retry: "Retrying", skipped: "Skipped" }[item.status] || item.status;
  const reason = item.error?.replace(/^(?:Error: |TDLibError: )+/, "");
  const tone = item.status === "sent" ? "good" : item.status === "failed" ? "bad" : item.status === "retry" ? "warn" : "";
  const timestamp = item.sentAt || item.createdAt;
  return `<article class="activity-entry">
    <div class="split"><strong>${html(item.destination || "Unavailable group")}</strong><time datetime="${html(timestamp)}">${html(date(timestamp))}</time></div>
    <div class="activity-meta">${badge(label, tone)}<small>${html(item.campaign)} · ${html(accountName(account(item.accountId)))}</small></div>
    ${item.status === "retry" && item.nextAttemptAt ? `<small>Next attempt · ${html(date(item.nextAttemptAt))}</small>` : ""}
    ${reason ? `<details><summary>Delivery details</summary><p class="hint">${html(reason)}</p></details>` : ""}
  </article>`;
}
function activityPage(result, campaign) {
  return (campaign ? back("Campaign", `campaign/${campaign.id}`) : "") + heading("Activity", refresh) +
    `<div class="list-tools"><label class="field">Campaign
      <select data-change="activity-campaign"><option value="">All campaigns</option>
        ${state.campaigns.map((item) => `<option value="${item.id}" ${campaign?.id === item.id ? "selected" : ""}>${html(item.name)}</option>`).join("")}
      </select></label>
      ${segments("Delivery status", state.activityFilter, [["all", "All"], ["sent", "Sent"], ["queued", "Queued"], ["issues", "Issues"]])}
    </div>` +
    (result.data.length ? `<div id="activity-results" class="group">${result.data.map(logEntry).join("")}</div>`
      : empty("No deliveries to show", state.activityFilter === "all" ? "Scheduled sends appear here as they’re processed." : "Choose All to see other delivery statuses.")) +
    (result.next ? button("Load earlier deliveries", { action: "older", value: result.next }) : "");
}
function planPage() {
  const overview = state.overview;
  return back("Overview", "home") + heading("Plan & limits") +
    `<section class="card panel stack"><h2>${planName()}</h2>
      ${overview.paidUntil ? `<p class="hint">Paid through ${html(date(overview.paidUntil))}</p>` : ""}
      <dl class="plan-grid">${metric("Accounts", number(overview.limits.accounts))}${metric("Campaigns", number(overview.limits.campaigns))}${metric("Daily sends", number(overview.limits.dailyMessages))}</dl>
      ${botLink("Manage plan in Telegram", "plan")}
    </section>`;
}

let renderCount = 0;
let context = {};
function formValues() {
  const form = screen.querySelector('form[data-form]:not([data-form="login"])');
  return form ? JSON.stringify([...new FormData(form)]) : null;
}
function hasFormChanges() {
  return Boolean(context.formValues && context.formValues !== formValues());
}
function syncClosingConfirmation() {
  if (state.login || hasSelectionChanges() || hasFormChanges()) telegram?.enableClosingConfirmation?.();
  else telegram?.disableClosingConfirmation?.();
}
function refreshResults() {
  const results = document.getElementById("results");
  if (results) results.innerHTML = route()[0] === "campaigns" ? campaignResults() : groupResults(context);
}
async function render(focus = false) {
  const turn = ++renderCount;
  screen.inert = true;
  const [page, rawId, rawDetail] = route();
  let content;
  const nextContext = { route: route().join("/") };
  try {
    const id = rawId ? decodeURIComponent(rawId) : "";
    const item = state.campaigns.find((entry) => entry.id === Number(id));
    if (["campaign", "targeting", "edit", "timing"].includes(page) && !item) throw new Error("This campaign is unavailable.");
    nextContext.item = item;
    switch (page) {
      case "campaigns": content = campaignList(); break;
      case "create": content = newCampaign(); break;
      case "campaign": content = campaignDetail(item, await data(`${campaignPath(item.id)}/review`)); break;
      case "edit": content = campaignEdit(item); break;
      case "timing": content = campaignTiming(item); break;
      case "accounts": content = accountList(); break;
      case "account": {
        const sender = account(id);
        if (!sender) throw new Error("This account is unavailable.");
        content = accountDetail(sender, sender.status === "logged_out" && await data(`${accountPath(id)}/restore`));
        break;
      }
      case "login": content = loginPage(account(id)); break;
      case "groups":
      case "group":
      case "targeting": {
        const targets = page === "targeting" ? (await data(campaignPath(item.id))).targets : [];
        const requested = page === "targeting" ? (rawDetail ? decodeURIComponent(rawDetail) : item.senderAccountId) : id;
        const sender = account(requested);
        const selectedAccount = (sender && (sender.status === "active" || targets.some((target) => target.accountId === requested && target.enabled)) ? sender : null)
          || activeAccounts()[0] || account(targets.find((target) => target.enabled)?.accountId);
        const groups = selectedAccount ? await data(`/groups?accountId=${enc(selectedAccount.accountId)}`) : [];
        Object.assign(nextContext, { groups, targets, selectedAccount });
        if (page === "group") {
          const target = groups.find((entry) => entry.chatId === decodeURIComponent(rawDetail || ""));
          if (!target || selectedAccount?.accountId !== id) throw new Error("This group is unavailable.");
          nextContext.group = target;
          content = groupDetail(target, selectedAccount);
        } else {
          if (item && selectedAccount) {
            const saved = membership(targets, selectedAccount.accountId);
            nextContext.picker = { saved, selected: new Set(saved) };
          }
          content = groupDirectory(nextContext);
        }
        break;
      }
      case "activity": content = activityPage(await requestActivity(id), item); break;
      case "plan": content = planPage(); break;
      default: content = home(); break;
    }
  } catch (error) {
    content = heading("Couldn’t open this screen") + empty(errorMessage(error), "", refresh);
  }
  if (turn !== renderCount) return;
  context = nextContext;
  screen.innerHTML = content;
  context.formValues = formValues();
  syncClosingConfirmation();
  screen.inert = false;
  shellNavigation();
  refreshResults();
  if (focus) screen.focus({ preventScroll: true });
}
function requestActivity(campaignId, before = "") {
  const params = new URLSearchParams({ status: state.activityFilter });
  if (campaignId) params.set("campaign", campaignId);
  if (before) params.set("before", before);
  return api(`/activity?${params}`);
}

async function confirmAction(title, message, label, danger = false) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-labelledby", "confirm-title");
  dialog.setAttribute("aria-describedby", "confirm-message");
  dialog.innerHTML = `<form method="dialog" class="stack"><h2 id="confirm-title">${html(title)}</h2>
    <p id="confirm-message" class="hint">${html(message)}</p><div class="controls">
    <button class="action secondary" value="no" autofocus>Go back</button>
    <button class="action ${danger ? "danger" : "primary"}" value="yes">${html(label)}</button>
  </div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
  const accepted = dialog.returnValue === "yes";
  dialog.remove();
  return accepted;
}
async function work(control, task) {
  if (state.busy) return;
  state.busy = true;
  const originallyDisabled = control?.disabled;
  if (control) control.disabled = true;
  screen.setAttribute("aria-busy", "true");
  showFeedback("");
  try { await task(); }
  catch (error) {
    showFeedback(errorMessage(error), true);
  } finally {
    if (control) control.disabled = originallyDisabled;
    state.busy = false;
    screen.removeAttribute("aria-busy");
  }
}
async function updated(message, to) {
  await refreshState();
  if (to) await go(to, true);
  else await render();
  showFeedback(message);
}
async function submitLogin(values, id, useBackupClient) {
  if (!state.login) {
    const phone = values.phone.replace(/[\s().-]/g, "");
    if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new Error("Include the country code, e.g. +15550100.");
    const result = await api("/accounts/login", "POST", { phone, ...(id ? { accountId: decodeURIComponent(id) } : {}), ...(useBackupClient ? { backup: true } : {}) });
    state.login = { accountId: result.accountId, phone, step: "code", deliveryHint: result.deliveryHint, resendAt: result.resendAt, codeUnavailable: result.codeUnavailable };
    telegram?.enableClosingConfirmation?.();
    await render(true);
    return;
  }
  const login = state.login;
  if (login.step === "code" && login.codeUnavailable) return;
  const entered = values.code?.trim();
  const code = login.step === "password" ? login.code : /^\d[\d\s]*$/.test(entered) ? entered.replace(/\s+/g, "") : entered;
  try {
    await api(`${accountPath(login.accountId)}/code`, "POST", { phone: login.phone, code, ...(values.password ? { password: values.password } : {}) });
  } catch (error) {
    if (!/SESSION_PASSWORD_NEEDED/.test(error.message)) throw error;
    state.login = { ...login, code, step: "password" };
    await render(true);
    return;
  }
  state.login = null;
  telegram?.disableClosingConfirmation?.();
  await updated("Account connected. Sync its groups to choose destinations.", `groups/${enc(login.accountId)}`);
}
screen.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  const [, id] = route();
  void work(event.submitter, async () => {
    switch (form.dataset.form) {
      case "login": return submitLogin(values, id, event.submitter?.value === "backup");
      case "create": {
        const { minutes, ...post } = values;
        const draft = await data("/campaigns", "POST", { ...post, intervalSeconds: Math.round(Number(minutes) * 60) });
        context.formValues = formValues();
        return updated("Draft saved.", `targeting/${draft.id}`);
      }
      case "timing": {
        await api(campaignPath(id), "PATCH", {
          intervalSeconds: Math.round(Number(values.minutes) * 60),
          dailyLimit: Number(values.dailyLimit),
          accountCooldownSeconds: Number(values.accountCooldownSeconds),
          groupCooldownSeconds: Number(values.groupCooldownSeconds),
        });
        context.formValues = formValues();
        return updated("Delivery settings saved.", `campaign/${id}`);
      }
      case "edit": {
        if (values.message) await api(`${campaignPath(id)}/text`, "PUT", { message: values.message, name: values.name });
        else await api(campaignPath(id), "PATCH", { name: values.name });
        context.formValues = formValues();
        return updated("Campaign saved.", `campaign/${id}`);
      }
      case "override": {
        await api(`${groupPath(context.selectedAccount.accountId, context.group.chatId)}/override`, "PATCH", { messageOverride: values.message.trim() ? values.message : null });
        return updated("Group message saved.");
      }
    }
  });
});
screen.addEventListener("input", (event) => {
  if (context.formValues) syncClosingConfirmation();
  if (event.target.matches("[data-compose]")) {
    const message = event.target.value;
    for (const preview of screen.querySelectorAll("[data-post-preview]")) preview.textContent = message || "Your post will appear here.";
    for (const count of screen.querySelectorAll("[data-character-count]")) count.textContent = `${number(message.length)} / 4,096`;
  }
  if (event.target.id !== "search") return;
  state.search = event.target.value;
  state.visible = 30;
  refreshResults();
});
screen.addEventListener("click", (event) => {
  const toggle = event.target.closest("[data-compose-toggle]");
  if (!toggle || state.busy) return;
  const visible = toggle.getAttribute("aria-pressed") !== "true";
  toggle.setAttribute("aria-pressed", String(visible));
  toggle.textContent = visible ? "Keep writing" : "Preview";
  document.getElementById("compose-preview").hidden = !visible;
  document.getElementById("compose-message").hidden = visible;
});
screen.addEventListener("invalid", (event) => {
  const toggle = screen.querySelector('[data-compose-toggle][aria-pressed="true"]');
  if (event.target.id === "compose-message" && toggle) toggle.click();
}, true);
screen.addEventListener("change", async (event) => {
  const target = event.target;
  const [page, id] = route();
  if (target.dataset.change === "group-account") {
    const accountId = target.value;
    target.value = context.selectedAccount.accountId;
    if (!state.busy) await go(page === "targeting" ? `targeting/${id}/${enc(accountId)}` : `groups/${enc(accountId)}`, true);
    return;
  }
  if (target.dataset.change === "activity-campaign") {
    if (!state.busy) await go(target.value ? `activity/${target.value}` : "activity", true);
    return;
  }
  if (target.dataset.change !== "target") return;
  if (state.busy) { target.checked = !target.checked; return; }
  if (target.checked) context.picker.selected.add(target.value);
  else context.picker.selected.delete(target.value);
  updatePicker();
  if (state.groupFilter !== "all") {
    const index = [...screen.querySelectorAll('[data-change="target"]')].indexOf(target);
    refreshResults();
    const remaining = screen.querySelectorAll('[data-change="target"]');
    (remaining[Math.min(index, remaining.length - 1)] || screen.querySelector("#search"))?.focus({ preventScroll: true });
  }
});

document.addEventListener("click", (event) => {
  const link = event.target.closest("[data-telegram-link]");
  if (link && telegram?.initData && telegram.openTelegramLink) {
    event.preventDefault();
    telegram.openTelegramLink(link.href);
    return;
  }
  const control = event.target.closest("button[data-go], button[data-action]");
  if (!control || state.busy) return;
  if (control.dataset.go) {
    if (control.closest("nav")) telegram?.HapticFeedback?.selectionChanged?.();
    go(control.dataset.go);
    return;
  }
  const [page, id] = route();
  const { action, value } = control.dataset;
  if (action === "filter") {
    if (page === "campaigns") state.campaignFilter = value;
    else if (page === "activity") state.activityFilter = value;
    else {
      state.groupFilter = value;
      state.visible = 30;
      for (const filter of screen.querySelectorAll('[data-action="filter"]')) filter.setAttribute("aria-pressed", String(filter === control));
      refreshResults();
      return;
    }
    state.visible = 30;
    void render().then(() => screen.querySelector(`[data-action="filter"][aria-pressed="true"]`)?.focus({ preventScroll: true }));
    return;
  }
  if (action === "more") { state.visible += 30; refreshResults(); return; }
  void work(control, async () => {
    const campaign = campaignPath(id);
    const sender = accountPath(id ? decodeURIComponent(id) : "");
    const selectedAccount = context.selectedAccount;
    switch (action) {
      case "refresh": await refreshState(); return render(true);
      case "sync":
        if (hasSelectionChanges() && !await confirmAction("Sync and discard changes?", "Save your selection first if you want to keep these changes.", "Discard & sync", true)) return;
        await api("/groups/sync", "POST", { accountId: selectedAccount.accountId });
        return updated("Telegram groups synced.");
      case "select-matches":
      case "clear-matches":
        for (const { chatId } of matchingGroups(context)) {
          if (action === "select-matches") context.picker.selected.add(chatId);
          else context.picker.selected.delete(chatId);
        }
        refreshResults();
        updatePicker();
        return;
      case "save-selection": {
        const changes = selectionChanges();
        const added = new Set(changes.add);
        const enablesPosting = context.groups.some((group) => !group.enabled && added.has(group.chatId));
        const running = context.item.status === "scheduled";
        const details = [
          running ? "The new destinations will apply to future rounds." : "",
          enablesPosting ? "Adding a group with posting off will also enable posting for that sender." : "",
        ].filter(Boolean).join(" ");
        if (details && !await confirmAction(running ? "Update a running campaign?" : "Enable posting for added groups?", details, "Save selection")) return;
        await api(`${campaign}/selection`, "PATCH", { accountId: selectedAccount.accountId, ...changes });
        context.picker.saved = new Set(context.picker.selected);
        return updated("Group selection saved.");
      }
      case "toggle-group":
        if (value === "off" && !await confirmAction("Disable group posting?", "Campaigns using this account will stop sending to this group.", "Disable posting", true)) return;
        await api(groupPath(selectedAccount.accountId, context.group.chatId), "PATCH", { enabled: value === "on" });
        return updated(value === "on" ? "Group enabled." : "Group disabled.");
      case "schedule":
        if (!await confirmAction(`${value}?`, `IOAds will queue the first round for ${countText(totals(Number(id)).ready)} and repeat every ${interval(context.item.intervalSeconds)}.`, value)) return;
        await api(`${campaign}/schedule`, "POST");
        return updated("Campaign scheduled.");
      case "pause":
        await api(`${campaign}/pause`, "POST");
        return updated("Campaign paused.");
      case "cancel":
        if (!await confirmAction("Stop this campaign?", "Queued deliveries will be skipped. You can restart the saved campaign later.", "Stop campaign", true)) return;
        await api(`${campaign}/cancel`, "POST");
        return updated("Campaign stopped.");
      case "delete-campaign":
        if (!await confirmAction("Delete this campaign?", "Its post, selections and delivery history will be removed.", "Delete campaign", true)) return;
        await api(campaign, "DELETE");
        return updated("Campaign deleted.", "campaigns");
      case "retry-senders":
        await api(`${campaign}/retry-senders`, "POST");
        return updated("Senders are ready to try on the next scheduled round.");
      case "forward-origin":
        await api(campaign, "PATCH", { keepForwardOrigin: value === "on" });
        return updated(value === "on" ? "Forward attribution enabled." : "Forward attribution removed.");
      case "resend-login": {
        const login = state.login;
        if (login?.step !== "code") return;
        const seconds = Math.ceil((login.resendAt - Date.now()) / 1000);
        if (seconds > 0) throw new Error(`Try again in ${seconds} seconds.`);
        const result = await api(`${accountPath(login.accountId)}/resend`, "POST");
        state.login = { ...login, deliveryHint: result.deliveryHint, resendAt: result.resendAt, codeUnavailable: result.codeUnavailable };
        return render(true);
      }
      case "cancel-login":
        await api(`${accountPath(state.login.accountId)}/cancel-login`, "POST");
        state.login = null;
        telegram?.disableClosingConfirmation?.();
        return updated("Login cancelled.", "accounts");
      case "cancel-pending-login":
        await api(`${sender}/cancel-login`, "POST");
        return updated("Login cancelled.", "accounts");
      case "restore": {
        const restored = await data(`${sender}/restore`, "POST");
        return updated(restored ? "Account restored. Sync its groups before scheduling." : "Telegram no longer accepts this session. Reconnect with a code.");
      }
      case "disconnect":
        if (!await confirmAction("Disconnect this account?", "It will stop sending. Other connected accounts can continue.", "Disconnect", true)) return;
        await api(`${sender}/logout`, "POST");
        return updated("Account disconnected.");
      case "remove-account":
        if (!await confirmAction("Remove this account?", "Its group access, selections and delivery history will be removed.", "Remove account", true)) return;
        await api(sender, "DELETE");
        return updated("Account removed.", "accounts");
      case "older": {
        const result = await requestActivity(id, value);
        document.getElementById("activity-results").insertAdjacentHTML("beforeend", result.data.map(logEntry).join(""));
        if (result.next) control.dataset.value = result.next;
        else control.remove();
        return;
      }
      case "retry": return boot();
    }
  });
});
window.addEventListener("popstate", () => {
  if (state.login) { history.pushState(null, "", "#login"); showFeedback("Finish or cancel this account login before leaving.", true); }
  else if (state.overview && (hasSelectionChanges() || hasFormChanges())) {
    const destination = route().join("/");
    if (destination !== context.route) {
      history.pushState(null, "", `#${context.route}`);
      void go(destination, true);
    }
  } else if (state.overview) { state.search = ""; state.visible = 30; state.groupFilter = "all"; void render(true); }
});

async function boot() {
  try {
    if (query.get("view") === "login") {
      const url = new URL(location.href);
      const sender = url.searchParams.get("account");
      url.searchParams.delete("view");
      url.searchParams.delete("account");
      url.hash = sender ? `login/${enc(sender)}` : "login";
      history.replaceState(null, "", url);
      query.delete("view");
    }
    if (!state.tenantId) {
      if (!telegram?.initData) {
        screen.innerHTML = heading("Open IOAds in Telegram") + empty("Open your workspace", "Use the Mini App button in your IOAds bot chat. If you rent IOAds, use the menu in your owner control bot.");
        return;
      }
      state.tenantId = (await request("/api/workspace")).data.tenantId;
    }
    await refreshState();
    await render();
  } catch (error) {
    screen.innerHTML = heading("Couldn’t open IOAds") + empty(errorMessage(error), "", error.status === 401 || error.status === 403 ? "" : button("Try again", { action: "retry", style: "primary" }));
  }
}
void boot();
