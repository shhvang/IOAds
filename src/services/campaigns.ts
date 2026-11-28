import type Database from "better-sqlite3";
import { now } from "../db.js";
import { config } from "../config.js";
import { adapterFor, requireAccount } from "./account.js";
import { writeAudit } from "./audit.js";
import { limitFor } from "./limits.js";
import { forwardPostingIssue, standalonePostingIssue } from "./plans.js";

const text = (value: unknown, field: string, max: number): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${field} must be 1-${max} characters`);
  return value;
};
const integer = (value: unknown, field: string, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${field} must be an integer between ${min} and ${max}`);
  return value;
};
const sender = (db: Database.Database, tenantId: string, accountId: unknown): string => {
  const value = text(accountId, "senderAccountId", 100);
  requireAccount(db, tenantId, value, true);
  return value;
};
function campaign(db: Database.Database, tenantId: string, id: number): unknown { return db.prepare("SELECT * FROM campaigns WHERE tenantId = ? AND id = ?").get(tenantId, id); }
export function listCampaigns(db: Database.Database, tenantId: string): unknown[] { return db.prepare("SELECT * FROM campaigns WHERE tenantId = ? ORDER BY id DESC").all(tenantId); }

// Shared by campaign readiness and delivery planning. An eligible paid group
// override uses its own plain text, independent of the campaign post.
export const senderHoldApplies = `(c.keepForwardOrigin=0 AND (t.tierCode NOT IN ('pro','business') OR COALESCE(g.messageOverride,'')='')
  AND CASE WHEN t.productId='ads-standalone' OR t.tierCode='free' THEN t.tierCode IN ('pro','business') ELSE c.inlineMode=0 END
  AND EXISTS (SELECT 1 FROM campaignSenderHolds h WHERE h.campaignId=c.id AND h.accountId=ct.accountId))`;

export function campaignAudience(db: Database.Database, tenantId: string, id?: number) {
  return db.prepare(`SELECT c.id AS campaignId, a.accountId, COUNT(*) AS selected,
    SUM(CASE WHEN g.enabled=1 AND g.chatKind='group' AND a.status='active' AND a.session IS NOT NULL
      AND a.telegramUserId IS NOT NULL AND a.telegramUserId!=t.ownerId AND NOT ${senderHoldApplies} THEN 1 ELSE 0 END) AS ready,
    MAX(CASE WHEN ${senderHoldApplies} THEN 1 ELSE 0 END) AS premiumRequired
    FROM campaignTargets ct JOIN campaigns c ON c.tenantId=ct.tenantId AND c.id=ct.campaignId
    JOIN groups g ON g.tenantId=ct.tenantId AND g.accountId=ct.accountId AND g.chatId=ct.chatId
    JOIN accounts a ON a.tenantId=ct.tenantId AND a.accountId=ct.accountId JOIN tenants t ON t.tenantId=ct.tenantId
    WHERE ct.tenantId=? AND ct.enabled=1 AND (? IS NULL OR c.id=?) GROUP BY c.id,a.accountId`)
    .all(tenantId, id ?? null, id ?? null) as Array<{ campaignId: number; accountId: string; selected: number; ready: number; premiumRequired: number }>;
}

export function legacyPremiumSelectionIssue(db: Database.Database, tenantId: string, campaignId: number): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM deliveries d JOIN campaignTargets ct
    ON d.tenantId=ct.tenantId AND d.campaignId=ct.campaignId AND d.accountId=ct.accountId AND d.chatId=ct.chatId
    WHERE d.tenantId=? AND d.campaignId=? AND ct.enabled=0 AND d.error LIKE '%needs Premium to send custom emoji.%' LIMIT 1`).get(tenantId, campaignId));
}

export function retryCampaignSenders(db: Database.Database, tenantId: string, id: number): void {
  const changed = db.prepare("DELETE FROM campaignSenderHolds WHERE tenantId=? AND campaignId=?").run(tenantId, id).changes;
  if (changed) writeAudit(db, tenantId, "campaign_senders_retried", { campaignId: id });
}

export function createCampaign(db: Database.Database, tenantId: string, input: { name: string; message: string; senderAccountId: string; intervalSeconds?: number; dailyLimit?: number; accountCooldownSeconds?: number; groupCooldownSeconds?: number }): unknown {
  if (Number((db.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE tenantId = ? AND status != 'cancelled'").get(tenantId) as { n: number }).n) >= limitFor(db, tenantId, "campaigns")) throw new Error("campaign limit reached");
  const name = text(input.name, "name", 120), message = text(input.message, "message", 4096), senderAccountId = sender(db, tenantId, input.senderAccountId);
  const intervalSeconds = integer(input.intervalSeconds ?? 3600, "intervalSeconds", 300, 3600), dailyLimit = integer(input.dailyLimit ?? 0, "dailyLimit", 0, 1_000_000), accountCooldownSeconds = integer(input.accountCooldownSeconds ?? 0, "accountCooldownSeconds", 0, 31_536_000), groupCooldownSeconds = integer(input.groupCooldownSeconds ?? 0, "groupCooldownSeconds", 0, 31_536_000);
  const result = db.prepare(`INSERT INTO campaigns (tenantId, name, senderAccountId, message, intervalSeconds, dailyLimit, accountCooldownSeconds, groupCooldownSeconds, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(tenantId, name, senderAccountId, message, intervalSeconds, dailyLimit, accountCooldownSeconds, groupCooldownSeconds, now(), now());
  writeAudit(db, tenantId, "campaign_created", { id: Number(result.lastInsertRowid), senderAccountId });
  return campaign(db, tenantId, Number(result.lastInsertRowid));
}

export function updateCampaign(db: Database.Database, tenantId: string, id: number, input: Record<string, unknown>): unknown {
  const current = campaign(db, tenantId, id) as { keepForwardOrigin: number; sourceChatId: string | null; forwardMessageId: number | null } | undefined;
  if (!current) throw new Error("campaign not found");
  const checks: Record<string, () => unknown> = { name: () => text(input.name, "name", 120), message: () => text(input.message, "message", 4096), senderAccountId: () => sender(db, tenantId, input.senderAccountId), intervalSeconds: () => integer(input.intervalSeconds, "intervalSeconds", 300, 3600), dailyLimit: () => integer(input.dailyLimit, "dailyLimit", 0, 1_000_000), accountCooldownSeconds: () => integer(input.accountCooldownSeconds, "accountCooldownSeconds", 0, 31_536_000), groupCooldownSeconds: () => integer(input.groupCooldownSeconds, "groupCooldownSeconds", 0, 31_536_000) };
  const updates = Object.keys(checks).filter((field) => input[field] !== undefined);
  if (input.senderAccountId !== undefined) sender(db, tenantId, input.senderAccountId);
  for (const field of updates) input[field] = checks[field]!();
  const contentChanged = updates.includes("message");
  const setters = updates.map((field) => `${field} = @${field}`);
  let keepForwardOrigin = current.keepForwardOrigin;
  if (input.keepForwardOrigin !== undefined) {
    if (typeof input.keepForwardOrigin !== "boolean") throw new Error("keepForwardOrigin must be boolean");
    if (input.keepForwardOrigin) {
      if (contentChanged) throw new Error("Send a forwarded Telegram post to keep its attribution.");
      const tenant = db.prepare("SELECT tierCode FROM tenants WHERE tenantId=?").get(tenantId) as { tierCode: string };
      const issue = forwardPostingIssue(tenant.tierCode, current);
      if (issue) throw new Error(issue);
    }
    keepForwardOrigin = Number(input.keepForwardOrigin);
  }
  if (contentChanged) {
    keepForwardOrigin = 0;
    setters.push("messageEntities='[]'", "sourceChatId=NULL", "sourceMessageId=NULL", "forwardMessageId=NULL",
      "richMessage=NULL", "richContent=NULL", "inlineOptions='{}'", "contentKind='text'");
  }
  const postingChanged = contentChanged || current.keepForwardOrigin !== keepForwardOrigin;
  if (postingChanged) setters.push("keepForwardOrigin=@keepForwardOrigin", "postRevision=postRevision+1");
  if (setters.length) db.transaction(() => {
    db.prepare(`UPDATE campaigns SET ${setters.join(", ")}, updatedAt = @updatedAt WHERE tenantId = @tenantId AND id = @id`).run({ ...input, keepForwardOrigin, updatedAt: now(), tenantId, id });
    if (postingChanged) db.prepare("DELETE FROM campaignSenderHolds WHERE tenantId=? AND campaignId=?").run(tenantId, id);
  })();
  writeAudit(db, tenantId, "campaign_updated", { id });
  return campaign(db, tenantId, id);
}
export type CampaignPost = {
  name: string;
  message: string;
  messageEntities: string;
  sourceChatId: string | null;
  sourceMessageId: number | null;
  forwardMessageId?: number | null;
  richMessage: string | null;
  richContent: string | null;
  inlineOptions: string;
  contentKind: "text" | "media" | "rich";
  inlineMode: number;
};

/** Replace every saved representation of a post together while retaining its schedule and targets. */
export function saveCampaignPost(db: Database.Database, tenantId: string, post: CampaignPost, accountId: string, campaignId?: number): number {
  return db.transaction(() => {
    let id: number;
    if (campaignId !== undefined) {
      const existing = campaign(db, tenantId, campaignId);
      if (!existing) throw new Error("campaign not found");
      id = campaignId;
    } else {
      id = (createCampaign(db, tenantId, { name: post.name, message: post.message, senderAccountId: accountId, intervalSeconds: 300 }) as { id: number }).id;
    }
    const name = text(post.name, "name", 120);
    const message = text(post.message, "message", 4096);
    db.prepare(`UPDATE campaigns SET name=?,message=?,messageEntities=?,sourceChatId=?,sourceMessageId=?,forwardMessageId=?,
      keepForwardOrigin=CASE WHEN ? IS NULL THEN 0 ELSE keepForwardOrigin END,
      richMessage=?,richContent=?,inlineOptions=?,contentKind=?,inlineMode=?,postRevision=postRevision+1,updatedAt=? WHERE tenantId=? AND id=?`)
      .run(name, message, post.messageEntities, post.sourceChatId, post.sourceMessageId, post.forwardMessageId ?? null, post.forwardMessageId ?? null,
        post.richMessage, post.richContent, post.inlineOptions, post.contentKind, post.inlineMode, now(), tenantId, id);
    db.prepare("DELETE FROM campaignSenderHolds WHERE tenantId=? AND campaignId=?").run(tenantId, id);
    if (campaignId !== undefined) writeAudit(db, tenantId, "campaign_content_updated", { id });
    return id;
  })();
}
export function deleteCampaign(db: Database.Database, tenantId: string, id: number): void { db.prepare("DELETE FROM campaigns WHERE tenantId = ? AND id = ?").run(tenantId, id); writeAudit(db, tenantId, "campaign_deleted", { id }); }
export function setCampaignStatus(db: Database.Database, tenantId: string, id: number, status: "scheduled" | "paused" | "cancelled"): void {
  const current = campaign(db, tenantId, id) as (Parameters<typeof standalonePostingIssue>[1] & { status: string }) | undefined;
  if (!current) throw new Error("campaign not found");
  if (status === "scheduled") {
    const tenant = db.prepare("SELECT productId,tierCode FROM tenants WHERE tenantId=?").get(tenantId) as { productId: string; tierCode: string };
    if (current.keepForwardOrigin || tenant.productId === "ads-standalone" || tenant.tierCode === "free") {
      const issue = standalonePostingIssue(tenant.tierCode, current, config.botUsername);
      if (issue) throw new Error(issue);
    }
    if (current.status === "cancelled" && Number((db.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE tenantId=? AND id!=? AND status!='cancelled'").get(tenantId, id) as { n: number }).n) >= limitFor(db, tenantId, "campaigns")) throw new Error("campaign limit reached");
    const audience = campaignAudience(db, tenantId, id);
    if (!audience.some((row) => row.ready)) {
      if (audience.some((row) => row.premiumRequired)) throw new Error("Use a Telegram Premium sender or replace the post without custom emoji, then try again.");
      throw new Error("Choose at least one enabled group before scheduling this campaign.");
    }
  }
  db.transaction(() => {
    db.prepare("UPDATE campaigns SET status=?, nextRunAt=CASE WHEN ?='scheduled' AND ?!='scheduled' THEN ? ELSE nextRunAt END, updatedAt=? WHERE tenantId=? AND id=?")
      .run(status, status, current.status, now(), now(), tenantId, id);
    if (status === "cancelled") {
      db.prepare("UPDATE deliveries SET status='skipped',error='campaign cancelled' WHERE tenantId=? AND campaignId=? AND status IN ('pending','retry')").run(tenantId, id);
    }
  })();
  writeAudit(db, tenantId, `campaign_${status}`, { id });
}
export async function addTarget(db: Database.Database, tenantId: string, id: number, chatId: string, accountId?: string): Promise<void> {
  const current = db.prepare("SELECT senderAccountId FROM campaigns WHERE tenantId = ? AND id = ?").get(tenantId, id) as { senderAccountId: string } | undefined;
  if (!current) throw new Error("campaign not found");
  const selectedAccountId = accountId ?? current.senderAccountId;
  requireAccount(db, tenantId, selectedAccountId, true);
  if (typeof chatId !== "string" || !chatId || chatId.length > 100) throw new Error("invalid chatId");
  const group = db.prepare("SELECT enabled FROM groups WHERE tenantId = ? AND accountId = ? AND chatId = ? AND chatKind='group'").get(tenantId, selectedAccountId, chatId) as { enabled: number } | undefined;
  if (!group) throw new Error("group not found for sender account");
  if (chatId === config.archiveChat) throw new Error("the archive chat cannot be a campaign target");
  if (!group.enabled && !(await adapterFor(db, tenantId, selectedAccountId).canPost(chatId))) throw new Error("selected account cannot post to this group");
  db.transaction(() => {
    const selected = db.prepare("SELECT enabled FROM campaignTargets WHERE tenantId=? AND campaignId=? AND accountId=? AND chatId=?").get(tenantId, id, selectedAccountId, chatId) as { enabled: number } | undefined;
    if (!selected?.enabled && Number((db.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE tenantId=? AND campaignId=? AND enabled=1").get(tenantId, id) as { n: number }).n) >= limitFor(db, tenantId, "targets")) throw new Error("target limit reached");
    db.prepare("INSERT INTO campaignTargets (campaignId, tenantId, accountId, chatId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(campaignId, accountId, chatId) DO UPDATE SET enabled=1, updatedAt=excluded.updatedAt").run(id, tenantId, selectedAccountId, chatId, now(), now());
  })();
  writeAudit(db, tenantId, "target_added", { campaignId: id, accountId: selectedAccountId, chatId });
}
export async function selectAllTargets(db: Database.Database, tenantId: string, id: number, accountId?: string, chatIds?: string[], removeChatIds?: string[]): Promise<{ selected: number; skipped: number }> {
  const current = db.prepare("SELECT senderAccountId FROM campaigns WHERE tenantId=? AND id=?").get(tenantId, id) as { senderAccountId: string } | undefined;
  if (!current) throw new Error("campaign not found");
  const selectedAccountId = accountId ?? current.senderAccountId;
  const needsActiveAccount = !removeChatIds || Boolean(chatIds?.length);
  requireAccount(db, tenantId, selectedAccountId, needsActiveAccount);
  const requested = chatIds && new Set(chatIds);
  const groups = (db.prepare("SELECT chatId,title,enabled FROM groups WHERE tenantId=? AND accountId=? AND chatKind='group' ORDER BY title").all(tenantId, selectedAccountId) as Array<{ chatId: string; title: string; enabled: number }>).filter((group) => !requested || requested.has(group.chatId));
  const adapter = groups.some((group) => !group.enabled && group.chatId !== config.archiveChat) ? adapterFor(db, tenantId, selectedAccountId) : null;
  const allowed: string[] = [];
  const unavailable: string[] = [];
  const missing = requested ? requested.size - groups.length : 0;
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(8, groups.length) }, async () => {
    while (cursor < groups.length) {
      const group = groups[cursor++]!;
      if (group.chatId === config.archiveChat) { unavailable.push(group.title); continue; }
      if (group.enabled) { allowed.push(group.chatId); continue; }
      try { if (await adapter?.canPost(group.chatId)) allowed.push(group.chatId); else unavailable.push(group.title); }
      catch { unavailable.push(group.title); }
    }
  }));
  const skipped = missing + unavailable.length;
  if (removeChatIds && skipped) {
    const names = unavailable.sort().slice(0, 3).map((title) => title.slice(0, 80)).join(", ");
    const remainder = skipped - Math.min(unavailable.length, 3);
    const issue = names ? `${names}${remainder ? ` and ${remainder} more` : ""}` : `${skipped} groups`;
    throw new Error(`Some chosen groups are no longer available: ${issue}. Check their posting permissions or unselect them.`);
  }
  allowed.sort();
  db.transaction(() => {
    if (!campaign(db, tenantId, id)) throw new Error("campaign not found");
    requireAccount(db, tenantId, selectedAccountId, needsActiveAccount);
    if (removeChatIds?.length) {
      const remove = db.prepare("UPDATE campaignTargets SET enabled=0,updatedAt=? WHERE tenantId=? AND campaignId=? AND accountId=? AND chatId=? AND enabled=1");
      for (const chatId of removeChatIds) remove.run(now(), tenantId, id, selectedAccountId, chatId);
    }
    const count = db.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE tenantId=? AND campaignId=? AND enabled=1").get(tenantId, id) as { n: number };
    const enabledTargets = new Set((db.prepare("SELECT chatId FROM campaignTargets WHERE tenantId=? AND campaignId=? AND accountId=? AND enabled=1").all(tenantId, id, selectedAccountId) as Array<{ chatId: string }>).map((row) => row.chatId));
    const added = allowed.filter((chatId) => !enabledTargets.has(chatId)).length;
    if (added && count.n + added > limitFor(db, tenantId, "targets")) throw new Error("target limit reached");
    const enabledGroups = (db.prepare("SELECT COUNT(*) AS n FROM groups WHERE tenantId=? AND enabled=1 AND chatKind='group'").get(tenantId) as { n: number }).n;
    const currentGroup = db.prepare("SELECT enabled FROM groups WHERE tenantId=? AND accountId=? AND chatId=? AND chatKind='group'");
    const enableCount = allowed.filter((chatId) => !(currentGroup.get(tenantId, selectedAccountId, chatId) as { enabled: number } | undefined)?.enabled).length;
    if (enableCount && enabledGroups + enableCount > limitFor(db, tenantId, "groups")) throw new Error("enabled group limit reached");
    const timestamp = now();
    const enableGroup = db.prepare("UPDATE groups SET enabled=1,updatedAt=? WHERE tenantId=? AND accountId=? AND chatId=? AND chatKind='group'");
    const add = db.prepare("INSERT INTO campaignTargets (campaignId,tenantId,accountId,chatId,createdAt,updatedAt) VALUES (?,?,?,?,?,?) ON CONFLICT(campaignId,accountId,chatId) DO UPDATE SET enabled=1,updatedAt=excluded.updatedAt");
    for (const chatId of allowed) {
      if (!enableGroup.run(timestamp, tenantId, selectedAccountId, chatId).changes) throw new Error("Group access changed. Refresh groups and try again.");
      add.run(id, tenantId, selectedAccountId, chatId, timestamp, timestamp);
    }
  }).immediate();
  writeAudit(db, tenantId, removeChatIds ? "targets_selection_updated" : "targets_selected_all", { campaignId: id, accountId: selectedAccountId, selected: allowed.length, skipped, removed: removeChatIds?.length });
  return { selected: allowed.length, skipped };
}
export function clearTargets(db: Database.Database, tenantId: string, id: number, accountId?: string): number {
  const current = campaign(db, tenantId, id) as { senderAccountId: string } | undefined;
  if (!current) throw new Error("campaign not found");
  const selectedAccountId = accountId ?? current.senderAccountId;
  const changed = db.prepare("UPDATE campaignTargets SET enabled=0,updatedAt=? WHERE tenantId=? AND campaignId=? AND accountId=? AND enabled=1").run(now(), tenantId, id, selectedAccountId).changes;
  if (changed) writeAudit(db, tenantId, "targets_cleared", { campaignId: id, accountId: selectedAccountId, count: changed });
  return changed;
}
export function updateTarget(db: Database.Database, tenantId: string, id: number, chatId: string, enabled: unknown, accountId?: string): void {
  if (typeof enabled !== "boolean") throw new Error("enabled must be boolean");
  const current = campaign(db, tenantId, id) as { senderAccountId: string } | undefined;
  if (!current) throw new Error("campaign not found");
  const selectedAccountId = accountId ?? current.senderAccountId;
  if (enabled) {
    requireAccount(db, tenantId, selectedAccountId, true);
    if (!db.prepare("SELECT 1 FROM groups WHERE tenantId=? AND accountId=? AND chatId=? AND chatKind='group' AND enabled=1").get(tenantId, selectedAccountId, chatId)) throw new Error("enabled group not found");
    const existing = db.prepare("SELECT enabled FROM campaignTargets WHERE tenantId=? AND campaignId=? AND accountId=? AND chatId=?").get(tenantId, id, selectedAccountId, chatId) as { enabled: number } | undefined;
    if (existing && !existing.enabled && Number((db.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE tenantId=? AND campaignId=? AND enabled=1").get(tenantId, id) as { n: number }).n) >= limitFor(db, tenantId, "targets")) throw new Error("target limit reached");
  }
  const result = db.prepare("UPDATE campaignTargets SET enabled=?,updatedAt=? WHERE campaignId=? AND tenantId=? AND accountId=? AND chatId=?").run(enabled ? 1 : 0, now(), id, tenantId, selectedAccountId, chatId);
  if (!result.changes) throw new Error("target not found");
  writeAudit(db, tenantId, enabled ? "target_enabled" : "target_disabled", { campaignId: id, accountId: selectedAccountId, chatId });
}
export function deleteTarget(db: Database.Database, tenantId: string, id: number, chatId: string, accountId?: string): void {
  const current = campaign(db, tenantId, id) as { senderAccountId: string } | undefined;
  if (!current) throw new Error("campaign not found");
  const selectedAccountId = accountId ?? current.senderAccountId;
  db.prepare("DELETE FROM campaignTargets WHERE campaignId=? AND tenantId=? AND accountId=? AND chatId=?").run(id, tenantId, selectedAccountId, chatId);
  writeAudit(db, tenantId, "target_deleted", { campaignId: id, accountId: selectedAccountId, chatId });
}
export function detail(db: Database.Database, tenantId: string, id: number): unknown { const row = campaign(db, tenantId, id); return row ? { ...(row as object), targets: db.prepare("SELECT * FROM campaignTargets WHERE tenantId = ? AND campaignId = ?").all(tenantId, id) } : undefined; }
