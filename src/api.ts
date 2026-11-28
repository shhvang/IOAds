import express, { Router, type Response } from "express";
import type Database from "better-sqlite3";
import { ownerAuth, standaloneAccessIssue, standaloneWorkspace, type OwnerRequest } from "./auth.js";
import { accountStatus, accounts, cancelLogin, loginComplete, loginStart, resendLoginCode, logout, deleteAccount, restoreAccount, canRestoreAccount } from "./services/account.js";
import { syncGroups, setGroup, setGroupOverride } from "./services/groups.js";
import { addTarget, campaignAudience, clearTargets, createCampaign, deleteCampaign, deleteTarget, detail, legacyPremiumSelectionIssue, listCampaigns, retryCampaignSenders, saveCampaignPost, selectAllTargets, setCampaignStatus, updateCampaign, updateTarget } from "./services/campaigns.js";
import { backupClientAvailable, config } from "./config.js";
import { tenantLimits } from "./services/limits.js";
import { standalonePostingIssue, tierRank } from "./services/plans.js";

const failure = (res: Response, error: unknown): void => { res.status(400).json({ error: String(error instanceof Error ? error.message : error) }); };
const text = (value: string | string[]): string => Array.isArray(value) ? value[0] : value;
const bodyText = (value: unknown, field: string): string => { if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`); return value; };
const groupIds = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.length || entry.length > 100)) throw new Error("Choose valid groups.");
  return [...new Set(value)];
};
const id = (value: string | string[]): number => { const parsed = Number(text(value)); if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("invalid id"); return parsed; };

export function createApiRouter(db: Database.Database): Router {
  const router = Router();
  router.use(express.json({ limit: "32kb" }));
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/workspace", (req, res) => {
    const workspace = standaloneWorkspace(db, req.header("x-telegram-init-data") ?? "");
    if (!workspace) return res.status(401).json({ error: "Open the Mini App from your IOAds bot chat after sending /start." });
    const issue = standaloneAccessIssue(workspace);
    if (issue) return res.status(403).json({ error: issue });
    res.json({ data: { tenantId: workspace.tenantId } });
  });
  router.use("/tenants/:tenantId", ownerAuth(db));

  router.get("/tenants/:tenantId/overview", (req, res) => {
    const tid = req.params.tenantId;
    const tenant = db.prepare("SELECT tierCode,state,runtime FROM tenants WHERE tenantId=?").get(tid) as { tierCode: string; state: string; runtime: string };
    const local = db.prepare("SELECT paidUntil FROM localUsers WHERE tenantId=?").get(tid) as { paidUntil: string | null } | undefined;
    const deliveryDays = db.prepare(`WITH RECURSIVE days(day) AS (
      SELECT date('now','-6 days') UNION ALL SELECT date(day,'+1 day') FROM days WHERE day<date('now')
    ), counts AS (
      SELECT substr(sentAt,1,10) AS day, COUNT(*) AS sent FROM deliveries
      WHERE tenantId=? AND status='sent' AND sentAt>=date('now','-6 days') GROUP BY substr(sentAt,1,10)
    )
    SELECT days.day, coalesce(counts.sent,0) AS sent FROM days LEFT JOIN counts USING(day) ORDER BY days.day`)
      .all(tid) as Array<{ day: string; sent: number }>;
    const sentToday = deliveryDays[6]!.sent;
    const enabledGroups = (db.prepare("SELECT COUNT(*) AS n FROM groups WHERE tenantId=? AND chatKind='group' AND enabled=1").get(tid) as { n: number }).n;
    res.json({ data: { ...tenant, limits: tenantLimits(db, tid), botUsername: local ? config.botUsername || null : null,
      standalone: Boolean(local), paidUntil: local?.paidUntil ?? null, archiveConfigured: Boolean(config.archiveChat), backupPhoneLogin: backupClientAvailable(), sentToday, enabledGroups, deliveryDays } });
  });
  router.get("/tenants/:tenantId/audience", (req, res) => res.json({ data: campaignAudience(db, req.params.tenantId) }));
  router.get("/tenants/:tenantId/campaigns/:id/review", (req, res) => {
    try {
      const tid = req.params.tenantId, campaignId = id(req.params.id);
      const post = db.prepare("SELECT * FROM campaigns WHERE tenantId=? AND id=?").get(tid, campaignId) as Parameters<typeof standalonePostingIssue>[1] | undefined;
      if (!post) return res.status(404).json({ error: "Campaign not found." });
      const tenant = db.prepare("SELECT tierCode,productId FROM tenants WHERE tenantId=?").get(tid) as { tierCode: string; productId: string };
      const postingIssue = post.keepForwardOrigin || tenant.productId === "ads-standalone" || tenant.tierCode === "free" ? standalonePostingIssue(tenant.tierCode, post, config.botUsername) : null;
      const previousPremiumError = legacyPremiumSelectionIssue(db, tid, campaignId);
      res.json({ data: { postingIssue, previousPremiumError } });
    } catch (error) { failure(res, error); }
  });
  router.post("/tenants/:tenantId/campaigns/:id/retry-senders", (req, res) => {
    try { retryCampaignSenders(db, req.params.tenantId, id(req.params.id)); res.status(204).end(); } catch (error) { failure(res, error); }
  });
  router.post("/tenants/:tenantId/campaigns/:id/select-groups", async (req, res) => {
    try {
      const ids = req.body.chatIds === undefined ? undefined : groupIds(req.body.chatIds);
      res.json({ data: await selectAllTargets(db, req.params.tenantId, id(req.params.id), bodyText(req.body.accountId, "accountId"), ids) });
    } catch (error) { failure(res, error); }
  });
  router.patch("/tenants/:tenantId/campaigns/:id/selection", async (req, res) => {
    try {
      const additions = groupIds(req.body.add);
      const removals = groupIds(req.body.remove);
      const adding = new Set(additions);
      if (removals.some((chatId) => adding.has(chatId))) throw new Error("A group can only be added or removed.");
      await selectAllTargets(db, req.params.tenantId, id(req.params.id), bodyText(req.body.accountId, "accountId"), additions, removals);
      res.status(204).end();
    } catch (error) { failure(res, error); }
  });
  router.post("/tenants/:tenantId/campaigns/:id/clear-groups", (req, res) => {
    try { res.json({ data: clearTargets(db, req.params.tenantId, id(req.params.id), bodyText(req.body.accountId, "accountId")) }); } catch (error) { failure(res, error); }
  });
  router.put("/tenants/:tenantId/campaigns/:id/text", (req, res) => {
    try {
      const tid = req.params.tenantId, campaignId = id(req.params.id);
      const post = db.prepare("SELECT name,senderAccountId,inlineMode FROM campaigns WHERE tenantId=? AND id=?").get(tid, campaignId) as
        { name: string; senderAccountId: string; inlineMode: number } | undefined;
      if (!post) return res.status(404).json({ error: "Campaign not found." });
      saveCampaignPost(db, tid, { name: req.body.name === undefined ? post.name : bodyText(req.body.name, "Campaign name"), message: bodyText(req.body.message, "Post"), messageEntities: "[]",
        sourceChatId: null, sourceMessageId: null, richMessage: null, richContent: null, inlineOptions: "{}", contentKind: "text", inlineMode: post.inlineMode }, post.senderAccountId, campaignId);
      res.status(204).end();
    } catch (error) { failure(res, error); }
  });

  router.get("/tenants/:tenantId/accounts", (req, res) => res.json({ data: accounts(db, req.params.tenantId) }));
  router.get("/tenants/:tenantId/account", (req, res) => res.json({ data: accountStatus(db, req.params.tenantId, typeof req.query.accountId === "string" ? req.query.accountId : undefined) }));
  router.post("/tenants/:tenantId/accounts/login", async (req: OwnerRequest, res) => {
    try {
      const { phone, accountId, backup } = req.body;
      if (backup !== undefined && typeof backup !== "boolean") throw new Error("backup must be a boolean");
      res.json(await loginStart(db, req.tenantId!, bodyText(phone, "phone"), accountId === undefined ? undefined : bodyText(accountId, "accountId"), "phone", backup));
    } catch (error) { failure(res, error); }
  });
  router.post("/tenants/:tenantId/accounts/:accountId/resend", async (req: OwnerRequest, res) => {
    try { res.json(await resendLoginCode(db, req.tenantId!, bodyText(req.params.accountId, "accountId"))); } catch (error) { failure(res, error); }
  });
  router.post("/tenants/:tenantId/accounts/:accountId/code", async (req: OwnerRequest, res) => { try { await loginComplete(db, req.tenantId!, bodyText(req.params.accountId, "accountId"), bodyText(req.body.phone, "phone"), bodyText(req.body.code, "code"), req.body.password === undefined ? undefined : bodyText(req.body.password, "password")); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.post("/tenants/:tenantId/accounts/:accountId/password", async (req: OwnerRequest, res) => { try { await loginComplete(db, req.tenantId!, bodyText(req.params.accountId, "accountId"), bodyText(req.body.phone, "phone"), bodyText(req.body.code, "code"), bodyText(req.body.password, "password")); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.post("/tenants/:tenantId/accounts/:accountId/logout", async (req: OwnerRequest, res) => { try { await logout(db, req.tenantId!, bodyText(req.params.accountId, "accountId")); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.delete("/tenants/:tenantId/accounts/:accountId", async (req: OwnerRequest, res) => { try { await deleteAccount(db, req.tenantId!, bodyText(req.params.accountId, "accountId")); res.status(204).end(); } catch (error) { failure(res, error); } });

  router.post("/tenants/:tenantId/accounts/:accountId/cancel-login", async (req, res) => {
    try { await cancelLogin(db, req.params.tenantId, req.params.accountId); res.status(204).end(); } catch (error) { failure(res, error); }
  });
  router.post("/tenants/:tenantId/accounts/:accountId/restore", async (req, res) => {
    try { res.json({ data: await restoreAccount(db, req.params.tenantId, req.params.accountId) }); } catch (error) { failure(res, error); }
  });
  router.get("/tenants/:tenantId/accounts/:accountId/restore", (req, res) => {
    res.json({ data: canRestoreAccount(db, req.params.tenantId, req.params.accountId) });
  });

  router.get("/tenants/:tenantId/groups", (req, res) => res.json({ data: db.prepare("SELECT tenantId, accountId, chatId, title, username, enabled, messageOverride, lastSentAt FROM groups WHERE tenantId = ? AND chatKind='group' AND (? IS NULL OR accountId = ?) ORDER BY title").all(req.params.tenantId, typeof req.query.accountId === "string" ? req.query.accountId : null, typeof req.query.accountId === "string" ? req.query.accountId : null) }));
  router.post("/tenants/:tenantId/groups/sync", async (req, res) => { try { res.json({ data: await syncGroups(db, req.params.tenantId, bodyText(req.body.accountId, "accountId")) }); } catch (error) { failure(res, error); } });
  router.patch("/tenants/:tenantId/groups/:accountId/:chatId", async (req: OwnerRequest, res) => { try { const tenant = db.prepare("SELECT tierCode FROM tenants WHERE tenantId = ?").get(req.tenantId) as { tierCode: string }; if (typeof req.body.enabled !== "boolean") throw new Error("enabled must be boolean"); await setGroup(db, req.tenantId!, text(req.params.accountId), text(req.params.chatId), req.body.enabled, req.body.messageOverride, tierRank(tenant.tierCode)); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.patch("/tenants/:tenantId/groups/:accountId/:chatId/override", (req: OwnerRequest, res) => { try { const tenant = db.prepare("SELECT tierCode FROM tenants WHERE tenantId = ?").get(req.tenantId) as { tierCode: string }; if (req.body.messageOverride !== null && typeof req.body.messageOverride !== "string") throw new Error("messageOverride must be a string or null"); setGroupOverride(db, req.tenantId!, text(req.params.accountId), text(req.params.chatId), req.body.messageOverride, tierRank(tenant.tierCode)); res.status(204).end(); } catch (error) { failure(res, error); } });

  router.get("/tenants/:tenantId/campaigns", (req, res) => res.json({ data: listCampaigns(db, req.params.tenantId) }));
  router.post("/tenants/:tenantId/campaigns", (req, res) => { try { res.status(201).json({ data: createCampaign(db, req.params.tenantId, req.body) }); } catch (error) { failure(res, error); } });
  router.get("/tenants/:tenantId/campaigns/:id", (req, res) => res.json({ data: detail(db, req.params.tenantId, id(req.params.id)) }));
  router.patch("/tenants/:tenantId/campaigns/:id", (req, res) => { try { res.json({ data: updateCampaign(db, req.params.tenantId, id(req.params.id), req.body) }); } catch (error) { failure(res, error); } });
  router.delete("/tenants/:tenantId/campaigns/:id", (req, res) => { try { deleteCampaign(db, req.params.tenantId, id(req.params.id)); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.post("/tenants/:tenantId/campaigns/:id/schedule", (req, res) => { try { setCampaignStatus(db, req.params.tenantId, id(req.params.id), "scheduled"); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.post("/tenants/:tenantId/campaigns/:id/pause", (req, res) => { try { setCampaignStatus(db, req.params.tenantId, id(req.params.id), "paused"); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.post("/tenants/:tenantId/campaigns/:id/cancel", (req, res) => { try { setCampaignStatus(db, req.params.tenantId, id(req.params.id), "cancelled"); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.post("/tenants/:tenantId/campaigns/:id/targets", async (req, res) => { try { await addTarget(db, req.params.tenantId, id(req.params.id), bodyText(req.body.chatId, "chatId"), req.body.accountId === undefined ? undefined : bodyText(req.body.accountId, "accountId")); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.patch("/tenants/:tenantId/campaigns/:id/targets/:chatId", (req, res) => { try { updateTarget(db, req.params.tenantId, id(req.params.id), text(req.params.chatId), req.body.enabled, req.body.accountId === undefined ? undefined : bodyText(req.body.accountId, "accountId")); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.delete("/tenants/:tenantId/campaigns/:id/targets/:chatId", (req, res) => { try { deleteTarget(db, req.params.tenantId, id(req.params.id), text(req.params.chatId), typeof req.query.accountId === "string" ? req.query.accountId : undefined); res.status(204).end(); } catch (error) { failure(res, error); } });
  router.get("/tenants/:tenantId/deliveries", (req, res) => res.json({ data: db.prepare("SELECT * FROM deliveries WHERE tenantId = ? ORDER BY id DESC LIMIT 200").all(req.params.tenantId) }));
  router.get("/tenants/:tenantId/activity", (req, res) => {
    try {
      const campaignId = typeof req.query.campaign === "string" ? id(req.query.campaign) : null;
      const status = ["sent", "queued", "issues"].find((value) => value === req.query.status) ?? null;
      const page = typeof req.query.before === "string" ? id(req.query.before) : null;
      const data = db.prepare(`SELECT d.id,d.campaignId,c.name AS campaign,g.title AS destination,d.accountId,
        d.status,d.error,d.createdAt,d.sentAt,d.nextAttemptAt FROM deliveries d JOIN campaigns c ON c.id=d.campaignId
        LEFT JOIN groups g ON g.tenantId=d.tenantId AND g.accountId=d.accountId AND g.chatId=d.chatId
        WHERE d.tenantId=? AND (? IS NULL OR d.campaignId=?) AND (? IS NULL OR d.id<?)
        AND (? IS NULL OR (?='sent' AND d.status='sent') OR (?='queued' AND d.status IN ('pending','claimed')) OR (?='issues' AND d.status IN ('failed','retry','skipped')))
        ORDER BY d.id DESC LIMIT 41`).all(req.params.tenantId, campaignId, campaignId, page, page, status, status, status, status) as Array<{ id: number }>;
      res.json({ data: data.slice(0, 40), next: data.length > 40 ? data[39]?.id : null });
    } catch (error) { failure(res, error); }
  });
  return router;
}
