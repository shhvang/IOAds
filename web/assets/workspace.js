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
  chat: '<path d="m3 11 18-7-5 16-5-5zm8 4 5-5"/>',
};
const icon = (name, css = "") => `<svg class="${css}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const html = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const enc = encodeURIComponent;
const number = (value) => Number(value).toLocaleString();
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
const refresh = '<button type="button" class="text" data-action="refresh">Refresh</button>';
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
  const dark = telegram?.colorScheme ? telegram.colorScheme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.scheme = dark ? "dark" : "light";
  const color = dark ? "#0d0d0f" : "#f2f2f7";
  document.querySelector('meta[name="theme-color"]').content = color;
  if (telegram?.isVersionAtLeast?.("6.9")) telegram.setHeaderColor?.(color);
  if (telegram?.isVersionAtLeast?.("6.1")) telegram.setBackgroundColor?.(color);
}
document.querySelector(".brand-icon").innerHTML = icon("campaigns");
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
  document.getElementById("plan").textContent = planName();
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
  if (/PHONE_CODE_INVALID/.test(value)) return "That code didn’t match. Check the code from Telegram and try again.";
  if (/PHONE_CODE_EXPIRED|login code was not requested/.test(value)) return "This code expired. Cancel this login and request a new code.";
  if (/PASSWORD_HASH_INVALID/.test(value)) return "That two-step verification password didn’t match.";
  if (/PHONE_NUMBER_INVALID/.test(value)) return "Check the phone number and include the country code.";
  if (/FLOOD_WAIT/.test(value)) return "Telegram is limiting requests. Wait a little before trying again.";
  if (/SESSION_ENCRYPTION_KEY/.test(value)) return "Account login is unavailable. Try again later.";
  if (value === "Failed to fetch") return "You’re offline or IOAds is unavailable. Try again when connected.";
  return value || "Something went wrong. Try again.";
}

function go(to, replace = false) {
  if (state.login && !to.startsWith("login")) {
    showFeedback("Finish or cancel this account login before leaving.", true);
    return;
  }
  state.search = "";
  state.visible = 30;
  state.groupFilter = "all";
  showFeedback("");
  history[replace ? "replaceState" : "pushState"](null, "", `#${to}`);
  window.scrollTo(0, 0);
  void render(true);
}
function shellNavigation() {
  const [page, id] = route();
  const current = { campaign: "campaigns", create: "campaigns", targeting: "campaigns", edit: "campaigns", timing: "campaigns", login: "accounts", account: "accounts", group: "groups" }[page] || page;
  const labels = [["home", "Home"], ["campaigns", "Campaigns"], ["accounts", "Accounts"], ["groups", "Groups"], ["activity", "Activity"]];
  const parent = { campaign: "campaigns", create: "campaigns", targeting: `campaign/${id}`, edit: `campaign/${id}`, timing: `campaign/${id}`, account: "accounts", group: `groups/${id}`, activity: id ? `campaign/${id}` : null, plan: "home" }[page];
  tabs.hidden = false;
  tabs.innerHTML = `<div class="tab-inner">${labels.map(([key, label]) =>
    `<button type="button" data-go="${key}" ${current === key ? 'aria-current="page"' : ""}>${icon(key)}<span>${label}</span></button>`).join("")}</div>`;
  telegram?.BackButton?.offClick?.(hostBack);
  if (parent) {
    telegram?.BackButton?.onClick?.(hostBack);
    telegram?.BackButton?.show?.();
  } else telegram?.BackButton?.hide?.();
}
function hostBack() {
  const [page, id] = route();
  go(({ targeting: `campaign/${id}`, edit: `campaign/${id}`, timing: `campaign/${id}`, group: `groups/${id}`, campaign: "campaigns", create: "campaigns", account: "accounts", activity: id ? `campaign/${id}` : "home", plan: "home" })[page] || "home");
}

function totals(id) {
  const rows = state.audience.filter((item) => item.campaignId === id);
  return { selected: rows.reduce((sum, item) => sum + item.selected, 0), ready: rows.reduce((sum, item) => sum + item.ready, 0), premium: rows.filter((item) => item.premiumRequired) };
}
function campaignStatus(item, audience) {
  if (item.status === "scheduled") return audience.ready ? badge("Scheduled", "good") : badge("No ready groups", "warn");
  return ({ draft: badge("Draft"), paused: badge("Paused", "warn"), cancelled: badge("Stopped") })[item.status] || badge(item.status);
}
function campaignRow(item) {
  const audience = totals(item.id);
  return row(item.name, `${audience.ready} ready · every ${interval(item.intervalSeconds)}`, `campaign/${item.id}`, "campaigns", campaignStatus(item, audience));
}
function nextStep() {
  const draft = state.campaigns.find((item) => item.status === "draft");
  const available = activeAccounts().length > 0;
  if (!available) {
    const prior = state.accounts.find((item) => item.phone);
    return prior ? ["Reconnect an account", "Restore a sender to work with its groups.", `account/${enc(prior.accountId)}`, "accounts"]
      : ["Connect an account", "Add the separate Telegram account that will send your posts.", "login", "accounts"];
  }
  if (draft) return ["Continue draft", draft.name, `campaign/${draft.id}`, "edit"];
  if (state.campaigns.filter((item) => item.status !== "cancelled").length < state.overview.limits.campaigns)
    return ["New campaign", "Write a post, choose groups, and review before starting.", "create", "plus"];
  return null;
}
function home() {
  const { sentToday, limits, enabledGroups, state: workspaceState, runtime } = state.overview;
  const running = state.campaigns.filter((item) => item.status === "scheduled" && totals(item.id).ready);
  const next = nextStep();
  const display = [
    ["Campaigns", "campaigns"], ["Accounts", "accounts"], ["Groups", "groups"], ["Activity", "activity"],
  ];
  return heading("Overview", refresh) +
    (workspaceState !== "active" || runtime !== "service" ? notice("This workspace is inactive. Scheduled delivery is paused.") : "") +
    `<section class="card overview" aria-label="Delivery overview">
      <div class="overview-top"><div><small>Sent today</small><strong>${number(sentToday)}</strong></div><small>of ${number(limits.dailyMessages)} daily</small></div>
      <progress aria-label="Daily send allowance used" value="${Math.min(sentToday, limits.dailyMessages)}" max="${Math.max(limits.dailyMessages, 1)}"></progress>
      <dl>${metric("Running", running.length)}${metric("Accounts", `${activeAccounts().length} / ${limits.accounts}`)}${metric("Enabled groups", number(enabledGroups))}</dl>
    </section>` +
    (next ? `<section class="card panel stack"><p class="hint">${html(next[1])}</p>${button(next[0], { to: next[2], glyph: next[3], style: "primary full" })}</section>` : "") +
    section("Quick access", `<div class="shortcuts">${display.map(([label, to]) =>
      `<button type="button" class="shortcut" data-go="${to}">${icon(to)}${label}</button>`).join("")}</div>`) +
    (running.length ? section("Scheduled campaigns", group(running.slice(0, 3).map(campaignRow))) : "") +
    group([row("Plan & limits", planName(), "plan", "clock")]);
}
function campaignList() {
  const filters = [["all", "All"], ["scheduled", "Scheduled"], ["draft", "Drafts"], ["paused", "Paused"]];
  const full = state.campaigns.filter((item) => item.status !== "cancelled").length >= state.overview.limits.campaigns;
  return heading("Campaigns", refresh) +
    (activeAccounts().length && !full ? button("New campaign", { to: "create", glyph: "plus", style: "primary" }) : "") +
    (!activeAccounts().length ? notice("Connect a sender account before creating a campaign.") : "") +
    (full ? `<p class="hint">${state.overview.limits.campaigns} campaign slots in use. Stopped campaigns don’t use a slot.</p>` : "") +
    (state.campaigns.length ? segments("Campaign status", state.campaignFilter, filters) + search("Find a campaign") + '<div id="results"></div>' :
      empty("No campaigns yet", "Start with a draft. Choose where and when it sends before you start it.", !activeAccounts().length ? button("Connect account", { to: "login" }) : ""));
}
function campaignResults() {
  const items = state.campaigns.filter((item) => (state.campaignFilter === "all" || item.status === state.campaignFilter) && matches(item.name));
  return items.length ? group(items.slice(0, state.visible).map(campaignRow)) + more(items.length) : empty("No matching campaigns", "Change the status filter or search.");
}
function botLink(label, start) {
  const username = state.overview.botUsername;
  if (!username || !/^[a-z0-9_]+$/i.test(username)) return "";
  return `<a class="action secondary" href="https://t.me/${username}?start=${enc(start)}" data-telegram-link>${icon("chat")}${html(label)}</a>`;
}
function newCampaign() {
  const accounts = activeAccounts();
  if (!accounts.length) return back("Campaigns", "campaigns") + heading("New campaign") + empty("Connect a sender first", "", button("Connect account", { to: "login" }));
  return back("Campaigns", "campaigns") + heading("New campaign") + `<form class="card panel stack" data-form="create">
    <label class="field">Campaign name<input name="name" maxlength="120" placeholder="e.g. Weekend offer" required></label>
    <label class="field">Post text<textarea name="message" maxlength="4096" placeholder="Write the message your groups will receive" required></textarea></label>
    ${accountSelect(accounts, accounts[0].accountId, "Sender account", "senderAccountId")}
    <button class="action primary" type="submit">Save draft & choose groups</button>
    ${botLink("Use a Telegram post instead", "campaign")}
  </form>`;
}
function accountSelect(accounts, selected, label, name, action = "") {
  return `<label class="field">${label}<select name="${name}" ${action ? `data-change="${action}"` : ""}>${accounts.map((item) =>
    `<option value="${html(item.accountId)}" ${item.accountId === selected ? "selected" : ""}>${html(accountName(item))}${item.displayName && item.phone ? ` · ${html(item.phone)}` : ""}</option>`).join("")}</select></label>`;
}
function campaignDetail(item, review) {
  const audience = totals(item.id);
  const running = item.status === "scheduled";
  const issue = review.postingIssue;
  const ready = audience.ready > 0 && !issue;
  const targetRoute = `targeting/${item.id}`;
  const usable = state.overview.state === "active" && state.overview.runtime === "service";
  const action = item.status === "paused" ? "Resume campaign" : item.status === "cancelled" ? "Restart campaign" : "Start campaign";
  const premiumNames = audience.premium.map((sender) => accountName(account(sender.accountId))).join(", ");
  return back("Campaigns", "campaigns") + heading(item.name, refresh) +
    `<section class="card overview"><div class="split"><h2>Schedule</h2>${campaignStatus(item, audience)}</div>
      <dl>${metric("Ready", number(audience.ready))}${metric("Selected", number(audience.selected))}${metric("Frequency", interval(item.intervalSeconds))}</dl>
      ${running && audience.ready && item.nextRunAt ? `<p class="hint">Next round · ${html(date(item.nextRunAt))}</p>` : ""}
      ${running ? button("Pause campaign", { action: "pause", style: "secondary" }) : ""}
    </section>` +
    (issue ? notice(issue) : "") +
    (!usable ? notice("This workspace is inactive. Activate it before starting a campaign.") : "") +
    (premiumNames ? `<section class="card panel stack"><h2>Sender needs Premium</h2><p class="hint">${html(premiumNames)} can’t send this post with its custom emoji. The selections are saved. Replace the post or retry after the account gets Premium.</p>${button("Retry blocked senders", { action: "retry-senders" })}</section>` : "") +
    (review.previousPremiumError ? notice("Some destinations may have been switched off after a custom emoji failure. Open Choose groups to select them again.") : "") +
    (!audience.selected && !review.previousPremiumError ? notice("Choose the groups that will receive this post.") : "") +
    (audience.selected > audience.ready && !premiumNames ? notice("Some selected destinations are unavailable. Check that their accounts are connected and their groups are enabled.") : "") +
    group([
      row("Choose groups", countText(audience.selected) + " selected", targetRoute, "groups"),
      row("Set frequency", `Every ${interval(item.intervalSeconds)}`, `timing/${item.id}`, "clock"),
      row("Delivery activity", "", `activity/${item.id}`, "activity"),
    ]) +
    section("Post preview", `<div class="card panel stack"><p class="post">${html(item.message)}</p>
      ${item.contentKind === "media" || item.contentKind === "rich" ? '<small>This preview shows text only. The saved Telegram post includes its original content.</small>' : ""}
      ${button("Edit post", { to: `edit/${item.id}`, glyph: "edit" })}</div>`) +
    `<div class="stack">
      ${running ? "" : ready && usable ? button(action, { action: "schedule", style: "primary", value: action })
        : !audience.selected ? button("Choose groups", { to: targetRoute, style: "primary" }) : ""}
      ${item.status === "cancelled" || item.status === "draft" ? button("Delete campaign", { action: "delete-campaign", style: "danger" })
        : button("Stop campaign", { action: "cancel", style: "danger" })}
    </div>`;
}
function campaignTiming(item) {
  return back("Campaign", `campaign/${item.id}`) + heading("Posting frequency") +
    `<form class="card panel stack" data-form="timing">
      <label class="field">Minutes between rounds<input type="number" name="minutes" min="5" max="60" step="any" value="${item.intervalSeconds / 60}" required></label>
      <p class="hint">Choose between 5 and 60 minutes. Daily limits and Telegram rate limits can delay individual deliveries.</p>
      <button class="action primary" type="submit">Save frequency</button>
    </form>`;
}
function campaignEdit(item) {
  const formatted = item.contentKind === "media" || item.contentKind === "rich" || item.messageEntities !== "[]" || !!item.sourceMessageId || !!item.richContent || !!item.richMessage || !!item.inlineOptions && item.inlineOptions !== "{}";
  return back("Campaign", `campaign/${item.id}`) + heading("Edit post") +
    `<form class="card panel stack" data-form="edit">
      <label class="field">Campaign name<input name="name" maxlength="120" value="${html(item.name)}" required></label>
      <label class="field">${formatted ? "Replace with plain text (optional)" : "Post text"}<textarea name="message" maxlength="4096" ${formatted ? "" : "required"}>${formatted ? "" : html(item.message)}</textarea></label>
      ${formatted ? '<p class="hint">Leave the post field empty to keep the saved Telegram post.</p>' : ""}
      <button class="action primary" type="submit">Save changes</button>
      ${botLink("Replace with a Telegram post", `edit_${item.id}`)}
    </form>`;
}
function more(total) {
  return total > state.visible ? `<div class="panel">${button("Show more", { action: "more" })}</div>` : "";
}
function groupDirectory({ item, selectedAccount, groups, targets }) {
  if (!selectedAccount) return heading("Groups") + empty("Connect a sender first", "Groups are loaded from a connected Telegram account.", button("Connect account", { to: "login", style: "primary" }));
  const targeting = Boolean(item);
  const available = targeting ? state.accounts.filter((sender) => sender.status === "active" || targets.some((target) => target.accountId === sender.accountId && target.enabled)) : activeAccounts();
  const targetCount = targets.filter((target) => target.accountId === selectedAccount.accountId && target.enabled).length;
  const path = targeting ? `campaign/${item.id}` : "groups";
  return (targeting ? back("Campaign", path) : "") +
    heading(targeting ? "Choose groups" : "Groups", button("Sync", { action: "sync", disabled: selectedAccount.status !== "active" })) +
    `<div class="card panel stack">${accountSelect(available, selectedAccount.accountId, "Telegram account", "accountId", "group-account")}
      <p class="hint">${targeting ? `${countText(targetCount)} selected for this account.` : `${number(groups.filter((entry) => entry.enabled).length)} enabled for this account.`}
      ${targeting && item.status === "scheduled" ? " Changes apply to the scheduled campaign immediately." : ""}</p>
    </div>` +
    (selectedAccount.status !== "active" ? notice("Reconnect this account to add destinations. You can still remove saved selections.") : "") +
    (targeting && groups.length ? `<div class="controls">${button("Select all groups", { action: "select-all", disabled: selectedAccount.status !== "active" })}${targetCount ? button("Clear selection", { action: "clear-groups" }) : ""}</div>` : "") +
    (groups.length ? segments("Group filter", state.groupFilter, [["all", "All"], ["selected", targeting ? "Selected" : "Enabled"]]) + search("Find a group") + '<div id="results"></div>'
      : empty("No groups loaded", "Sync to list the groups this account already belongs to.", selectedAccount.status === "active" ? button("Sync groups", { action: "sync" }) : "")) +
    (targeting ? button("Review campaign", { to: path, style: "primary" }) : "");
}
function groupResults(context) {
  const { item, selectedAccount, groups, targets } = context;
  if (!selectedAccount) return "";
  const selected = new Set(targets.filter((target) => target.accountId === selectedAccount.accountId && target.enabled).map((target) => target.chatId));
  const shown = groups.filter((entry) => matches(entry.title, entry.username) && (state.groupFilter === "all" || (item ? selected.has(entry.chatId) : entry.enabled)));
  if (!shown.length) return empty("No matching groups", "Change the filter or search.");
  return group(shown.slice(0, state.visible).map((entry) => item
    ? `<label class="row"><input type="checkbox" data-change="target" value="${html(entry.chatId)}" ${selected.has(entry.chatId) ? "checked" : ""}
        ${selectedAccount.status !== "active" && !selected.has(entry.chatId) ? "disabled" : ""}><span class="row-copy"><strong>${html(entry.title)}</strong>
        ${selected.has(entry.chatId) && !entry.enabled ? "<small>Posting disabled for this group</small>" : entry.username ? `<small>@${html(entry.username)}</small>` : ""}</span></label>`
    : row(entry.title, entry.username ? "@" + entry.username : "", `group/${enc(selectedAccount.accountId)}/${enc(entry.chatId)}`, "groups", badge(entry.enabled ? "Enabled" : "Off", entry.enabled ? "good" : "")))) + more(shown.length);
}
function groupDetail(entry, sender) {
  return back("Groups", `groups/${enc(sender.accountId)}`) + heading(entry.title) +
    group([row("Telegram account", accountName(sender), `account/${enc(sender.accountId)}`, "accounts"), row("Group posting", entry.enabled ? "Enabled" : "Off", null, "groups")]) +
    button(entry.enabled ? "Disable group posting" : "Enable group posting", { action: "toggle-group", value: entry.enabled ? "off" : "on", style: entry.enabled ? "danger" : "primary" }) +
    (paidPlan() ? section("Custom group message", `<form class="card panel stack" data-form="override">
      <label class="field">Message<textarea name="message" maxlength="4096" placeholder="Use the campaign post"${sender.status !== "active" ? " disabled" : ""}>${html(entry.messageOverride || "")}</textarea></label>
      <p class="hint">This message replaces the campaign post for this account and group. Clear it to use the campaign post again.</p>
      <button class="action primary" type="submit" ${sender.status !== "active" ? "disabled" : ""}>Save message</button>
    </form>`) : "");
}
function accountList() {
  const slots = state.overview.limits.accounts;
  const occupied = state.accounts.filter((entry) => ["active", "connecting"].includes(entry.status)).length;
  return heading("Accounts", refresh) +
    (occupied < slots ? button("Connect account", { to: "login", glyph: "plus", style: "primary" }) : "") +
    `<p class="hint">${activeAccounts().length} connected · ${slots} plan slots</p>` +
    (state.accounts.length ? group(state.accounts.map((entry) => row(accountName(entry), entry.displayName ? entry.phone : "",
      `account/${enc(entry.accountId)}`, "accounts", badge(accountStatus(entry.status), entry.status === "active" ? "good" : "warn"))))
      : empty("No connected accounts", "Connect a separate Telegram account to send campaigns."));
}
function accountDetail(item, restorable) {
  const id = enc(item.accountId);
  return back("Accounts", "accounts") + heading(accountName(item)) +
    group([row("Status", accountStatus(item.status), null, "accounts"), ...(item.displayName && item.phone ? [row("Phone", item.phone)] : [])]) +
    (item.status === "active" ? group([row("Manage groups", "", `groups/${id}`, "groups")]) : "") +
    `<div class="stack">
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
  const title = { phone: item ? "Reconnect account" : "Connect account", code: "Enter Telegram code", password: "Two-step verification" }[step];
  const field = step === "phone" ? `<label class="field">Phone number<input name="phone" type="tel" autocomplete="tel" value="${html(item?.phone || "")}" placeholder="+1 555 0100" required></label>
    <p class="hint">Use a separate Telegram account with its country code. Telegram sends a sign-in code to that account.</p>`
    : step === "code" ? '<label class="field">Login code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]+" required></label><p class="hint">Enter the code Telegram sent to the account you’re connecting.</p>'
    : '<label class="field">Telegram password<input name="password" type="password" autocomplete="current-password" required></label><p class="hint">This sender has two-step verification enabled.</p>';
  return (!login ? back("Accounts", item ? `account/${enc(item.accountId)}` : "accounts") : "") + heading(title) +
    `<form class="card panel stack" data-form="login">${field}
      <button class="action primary" type="submit">${step === "phone" ? "Send login code" : "Verify & connect"}</button>
      ${login ? button("Cancel login", { action: "cancel-login" }) : ""}
    </form>`;
}
function logEntry(item) {
  const label = { sent: "Sent", failed: "Failed", pending: "Queued", claimed: "Sending", retry: "Retrying", skipped: "Skipped" }[item.status] || item.status;
  const reason = item.error?.replace(/^(?:Error: |TDLibError: )+/, "");
  const tone = item.status === "sent" ? "good" : item.status === "failed" ? "bad" : item.status === "retry" ? "warn" : "";
  return `<article class="activity-entry">
    <div class="split"><strong>${html(item.destination || "Unavailable group")}</strong>${badge(label, tone)}</div>
    <small>${html(item.campaign)} · ${html(accountName(account(item.accountId)))} · ${html(date(item.sentAt || item.createdAt))}</small>
    ${item.status === "retry" && item.nextAttemptAt ? `<small>Next attempt · ${html(date(item.nextAttemptAt))}</small>` : ""}
    ${reason ? `<details><summary>Delivery details</summary><p class="hint">${html(reason)}</p></details>` : ""}
  </article>`;
}
function activityPage(result, campaign) {
  return (campaign ? back("Campaign", `campaign/${campaign.id}`) : "") + heading("Activity", refresh) +
    (campaign ? `<p class="hint">${html(campaign.name)}</p>` : "") +
    segments("Delivery status", state.activityFilter, [["all", "All"], ["sent", "Sent"], ["issues", "Issues"]]) +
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
function refreshResults() {
  const results = document.getElementById("results");
  if (results) results.innerHTML = route()[0] === "campaigns" ? campaignResults() : groupResults(context);
}
async function render(focus = false) {
  const turn = ++renderCount;
  const [page, rawId, rawDetail] = route();
  let content;
  const nextContext = {};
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
          if (!target || selectedAccount.accountId !== id) throw new Error("This group is unavailable.");
          nextContext.group = target;
          content = groupDetail(target, selectedAccount);
        } else content = groupDirectory(nextContext);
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
async function work(control, task, restore = true) {
  if (state.busy) return;
  state.busy = true;
  const originallyDisabled = control?.disabled;
  if (control) control.disabled = true;
  screen.setAttribute("aria-busy", "true");
  showFeedback("");
  try { await task(); }
  catch (error) {
    if (restore && control?.type === "checkbox") control.checked = !control.checked;
    showFeedback(errorMessage(error), true);
  } finally {
    if (control) control.disabled = originallyDisabled;
    state.busy = false;
    screen.removeAttribute("aria-busy");
  }
}
async function updated(message, to) {
  await refreshState();
  if (to) go(to, true);
  else await render();
  showFeedback(message);
}
async function submitLogin(values, id) {
  if (!state.login) {
    const phone = values.phone.replace(/[\s().-]/g, "");
    if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new Error("Include the country code, e.g. +15550100.");
    const result = await api("/accounts/login", "POST", { phone, ...(id ? { accountId: decodeURIComponent(id) } : {}) });
    state.login = { accountId: result.accountId, phone, step: "code" };
    telegram?.enableClosingConfirmation?.();
    await render(true);
    return;
  }
  const login = state.login;
  const code = login.step === "code" ? values.code : login.code;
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
  const [page, id] = route();
  void work(event.submitter, async () => {
    switch (form.dataset.form) {
      case "login": return submitLogin(values, id);
      case "create": {
        const draft = await data("/campaigns", "POST", { ...values, intervalSeconds: 3600 });
        return updated("Draft saved.", `targeting/${draft.id}`);
      }
      case "timing": {
        await api(campaignPath(id), "PATCH", { intervalSeconds: Math.round(Number(values.minutes) * 60) });
        return updated("Frequency saved.", `campaign/${id}`);
      }
      case "edit": {
        if (values.message) await api(`${campaignPath(id)}/text`, "PUT", { message: values.message, name: values.name });
        else await api(campaignPath(id), "PATCH", { name: values.name });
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
  if (event.target.id !== "search") return;
  state.search = event.target.value;
  state.visible = 30;
  refreshResults();
});
screen.addEventListener("change", (event) => {
  const target = event.target;
  const [page, id] = route();
  const change = target.dataset.change;
  if (change === "group-account") {
    if (!state.busy) go(page === "targeting" ? `targeting/${id}/${enc(target.value)}` : `groups/${enc(target.value)}`, true);
    return;
  }
  if (change !== "target") return;
  if (state.busy) { target.checked = !target.checked; return; }
  void work(target, async () => {
    const selected = target.checked;
    const accountId = context.selectedAccount.accountId;
    if (selected) {
      const result = await data(`${campaignPath(id)}/select-groups`, "POST", { accountId, chatIds: [target.value] });
      if (!result.selected) throw new Error("This account can’t post to that group. Sync groups to check access.");
    } else {
      await api(`${campaignPath(id)}/targets/${enc(target.value)}`, "PATCH", { accountId, enabled: false });
    }
    await updated(selected ? "Group selected." : "Group removed from this campaign.");
    [...screen.querySelectorAll('[data-change="target"]')].find((entry) => entry.value === target.value)?.focus({ preventScroll: true });
  });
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
    else state.groupFilter = value;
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
        await api("/groups/sync", "POST", { accountId: selectedAccount.accountId });
        return updated("Telegram groups synced.");
      case "select-all": {
        if (!await confirmAction("Select all groups?", "IOAds will check posting access and add available groups from this account. If this campaign is scheduled, new destinations can receive future sends.", "Select groups")) return;
        const result = await data(`${campaign}/select-groups`, "POST", { accountId: selectedAccount.accountId });
        return updated(`${countText(result.selected)} selected${result.skipped ? ` · ${result.skipped} unavailable` : ""}.`);
      }
      case "clear-groups":
        if (!await confirmAction("Clear this account’s selection?", "This removes the destinations from this campaign for the selected account.", "Clear selection", true)) return;
        await api(`${campaign}/clear-groups`, "POST", { accountId: selectedAccount.accountId });
        return updated("Selection cleared.");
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
  else if (state.overview) { state.search = ""; state.visible = 30; void render(true); }
});

async function boot() {
  try {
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
