import type Database from "better-sqlite3";
import { config } from "../config.js";
import { now } from "../db.js";
import { adapterFor } from "./account.js";
import type { TelegramAdapter } from "../telegram.js";
import { standalonePostingIssue, tierRank } from "./plans.js";
import { tenantLimits } from "./limits.js";
import { senderHoldApplies } from "./campaigns.js";
import { groupReady, recordSenderFailure, recordSenderSuccess, reserveSender, senderReady } from "./delivery-safety.js";

const LEASE_MS = 120_000;
type Delivery = { id: number; tenantId: string; campaignId: number; accountId: string; chatId: string; telegramUserId: number; attempts: number;
  postRevision: number; message: string; messageEntities: string; messageOverride: string | null; sourceChatId: string | null;
  sourceMessageId: number | null; forwardMessageId: number | null; keepForwardOrigin: number;
  inlineMode: number; contentKind: string; richContent: string | null; richMessage: string | null;
  inlineOptions: string | null; tierCode: string; productId: string; groupCooldownSeconds: number;
  accountCooldownSeconds: number };

const nextDay = (): string => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
};

function planDeliveries(db: Database.Database): void {
  const skipped = db.prepare("UPDATE deliveries SET status='skipped',error='account or target unavailable' WHERE status IN ('pending','retry') AND (NOT EXISTS (SELECT 1 FROM accounts a JOIN tenants t ON t.tenantId=a.tenantId WHERE a.tenantId=deliveries.tenantId AND a.accountId=deliveries.accountId AND a.status='active' AND a.session IS NOT NULL AND a.telegramUserId IS NOT NULL AND a.telegramUserId!=t.ownerId) OR NOT EXISTS (SELECT 1 FROM groups g WHERE g.tenantId=deliveries.tenantId AND g.accountId=deliveries.accountId AND g.chatId=deliveries.chatId AND g.enabled=1 AND g.chatKind='group') OR NOT EXISTS (SELECT 1 FROM campaignTargets ct WHERE ct.campaignId=deliveries.campaignId AND ct.accountId=deliveries.accountId AND ct.chatId=deliveries.chatId AND ct.enabled=1))").run();
  if (skipped.changes > 0) console.log(`[planner] skipped ${skipped.changes} deliveries (unavailable)`);
  const due = db.prepare("SELECT c.id FROM campaigns c JOIN tenants t ON t.tenantId=c.tenantId LEFT JOIN localUsers u ON u.tenantId=c.tenantId WHERE c.status='scheduled' AND (c.nextRunAt IS NULL OR c.nextRunAt<=?) AND t.state='active' AND t.runtime='service' AND COALESCE(t.suspendReason,'')!='blocked' AND (u.forceJoined IS NULL OR u.forceJoined=1) ORDER BY c.nextRunAt,c.id LIMIT 1000").all(now()) as Array<{ id: number }>;
  console.log(`[planner] ${due.length} campaigns due`);
  const plan = db.transaction((id: number) => {
    const c = db.prepare("SELECT c.*,t.state,t.runtime,t.suspendReason,u.forceJoined FROM campaigns c JOIN tenants t ON t.tenantId=c.tenantId LEFT JOIN localUsers u ON u.tenantId=c.tenantId WHERE c.id=?").get(id) as Record<string, unknown> | undefined;
    if (!c) { console.log(`[planner] campaign ${id}: not found`); return; }
    if (c.status !== "scheduled") { console.log(`[planner] campaign ${id}: status=${c.status}`); return; }
    if (c.state !== "active") { console.log(`[planner] campaign ${id}: tenant state=${c.state}`); return; }
    if (c.runtime !== "service") { console.log(`[planner] campaign ${id}: runtime=${c.runtime}`); return; }
    if (c.suspendReason === "blocked") { console.log(`[planner] campaign ${id}: suspended`); return; }
    if (c.forceJoined === 0) { console.log(`[planner] campaign ${id}: forceJoined=0`); return; }
    const time = now();
    if (c.nextRunAt && String(c.nextRunAt) > time) return;
    db.prepare("UPDATE campaigns SET nextRunAt=?,updatedAt=? WHERE id=?").run(new Date(Date.now() + Number(c.intervalSeconds) * 1000).toISOString(), time, id);
    const occurrence = `${id}:${c.nextRunAt ?? time}`;
    const inserted = db.prepare(`INSERT OR IGNORE INTO deliveries (tenantId,campaignId,chatId,accountId,occurrenceKey,status,attempts,nextAttemptAt,createdAt)
      SELECT ct.tenantId,ct.campaignId,ct.chatId,ct.accountId,? || ':' || ct.accountId || ':' || ct.chatId,'pending',0,?,?
      FROM campaignTargets ct JOIN groups g ON g.tenantId=ct.tenantId AND g.accountId=ct.accountId AND g.chatId=ct.chatId
      JOIN accounts a ON a.tenantId=ct.tenantId AND a.accountId=ct.accountId JOIN tenants t ON t.tenantId=ct.tenantId JOIN campaigns c ON c.id=ct.campaignId
      WHERE ct.campaignId=? AND ct.tenantId=? AND ct.enabled=1 AND g.enabled=1 AND g.chatKind='group' AND a.status='active' AND a.session IS NOT NULL AND a.telegramUserId IS NOT NULL AND a.telegramUserId!=t.ownerId
      AND NOT ${senderHoldApplies}
      AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.campaignId=ct.campaignId AND d.accountId=ct.accountId
        AND d.chatId=ct.chatId AND d.status IN ('pending','retry','claimed'))`)
      .run(occurrence, time, time, id, c.tenantId);
    console.log(`[planner] campaign ${id}: planned ${inserted.changes} deliveries`);
  });
  for (const row of due) plan(row.id);
}

function claimDelivery(db: Database.Database): Delivery | "deferred" | null {
  return db.transaction(() => {
    const time = now();
    const candidate = db.prepare(`SELECT d.id,d.tenantId,d.campaignId,d.accountId,a.telegramUserId,c.dailyLimit
      FROM deliveries d JOIN campaigns c ON c.id=d.campaignId JOIN tenants t ON t.tenantId=d.tenantId
      JOIN accounts a ON a.tenantId=d.tenantId AND a.accountId=d.accountId
      JOIN groups g ON g.tenantId=d.tenantId AND g.accountId=d.accountId AND g.chatId=d.chatId
      JOIN campaignTargets ct ON ct.campaignId=d.campaignId AND ct.accountId=d.accountId AND ct.chatId=d.chatId
      LEFT JOIN localUsers u ON u.tenantId=d.tenantId
      LEFT JOIN senderCampaignPacing p ON p.campaignId=d.campaignId AND p.accountId=d.accountId
      WHERE d.status IN ('pending','retry') AND (d.nextAttemptAt IS NULL OR d.nextAttemptAt<=@time)
        AND c.status='scheduled' AND t.state='active' AND t.runtime='service' AND COALESCE(t.suspendReason,'')!='blocked'
        AND (u.forceJoined IS NULL OR u.forceJoined=1) AND (u.blocked IS NULL OR u.blocked=0)
        AND a.status='active' AND a.session IS NOT NULL AND a.telegramUserId IS NOT NULL AND a.telegramUserId!=t.ownerId
        AND g.enabled=1 AND g.chatKind='group' AND ct.enabled=1 AND NOT ${senderHoldApplies}
        AND ${senderReady} AND ${groupReady("d.chatId")}
        AND NOT EXISTS (SELECT 1 FROM deliveries previous WHERE previous.campaignId=d.campaignId
          AND previous.accountId=d.accountId AND previous.chatId=d.chatId AND previous.status='sent'
          AND previous.sentAt>strftime('%Y-%m-%dT%H:%M:%fZ',@time,'-' || c.intervalSeconds || ' seconds'))
        AND (t.tierCode IN ('pro','business') AND COALESCE(g.messageOverride,'')!='' OR NOT EXISTS (
          SELECT 1 FROM campaignSourceBackoff source WHERE source.campaignId=c.id AND source.accountId=a.accountId
            AND source.postRevision=c.postRevision AND source.retryAt>@time))
        AND (c.groupCooldownSeconds=0 OR g.lastSentAt IS NULL
          OR strftime('%Y-%m-%dT%H:%M:%fZ',g.lastSentAt,'+' || c.groupCooldownSeconds || ' seconds')<=@time)
        AND NOT EXISTS (
          SELECT 1 FROM adminBroadcastTargets priority JOIN adminBroadcasts b ON b.id=priority.broadcastId
          JOIN groups pg ON pg.tenantId=priority.tenantId AND pg.accountId=priority.accountId AND pg.chatId=priority.chatId
          WHERE priority.accountId=d.accountId AND priority.kind='userbot' AND priority.status IN ('pending','retry')
            AND (priority.nextAttemptAt IS NULL OR priority.nextAttemptAt<=@time) AND b.status='running'
            AND pg.enabled=1 AND pg.chatKind='group' AND ${groupReady("priority.chatId")}
        )
      ORDER BY p.lastAttemptAt,d.nextAttemptAt,d.id LIMIT 1`)
      .get({ time }) as { id: number; tenantId: string; campaignId: number; accountId: string; telegramUserId: number; dailyLimit: number } | undefined;
    if (!candidate) { console.log(`[claimer] no claimable deliveries`); return null; }
    const limits = tenantLimits(db, candidate.tenantId);
    const day = time.slice(0, 10);
    const count = (campaignId?: number): number => (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE tenantId=? AND (? IS NULL OR campaignId=?) AND ((status='sent' AND sentAt>=?) OR (status='claimed' AND claimedAt>=?))")
      .get(candidate.tenantId, campaignId ?? null, campaignId ?? null, day, day) as { n: number }).n;
    const tenantCount = count(), campaignCount = count(candidate.campaignId);
    if (tenantCount >= limits.dailyMessages) { 
      console.log(`[claimer] delivery ${candidate.id}: tenant daily limit (${tenantCount}/${limits.dailyMessages})`);
      db.prepare("UPDATE deliveries SET status='retry',nextAttemptAt=? WHERE id=?").run(nextDay(), candidate.id);
      return "deferred";
    }
    if (candidate.dailyLimit > 0 && campaignCount >= candidate.dailyLimit) {
      console.log(`[claimer] delivery ${candidate.id}: campaign daily limit (${campaignCount}/${candidate.dailyLimit})`);
      db.prepare("UPDATE deliveries SET status='retry',nextAttemptAt=? WHERE id=?").run(nextDay(), candidate.id);
      return "deferred";
    }
    reserveSender(db, candidate.telegramUserId, time);
    db.prepare(`INSERT INTO senderCampaignPacing(campaignId,accountId,lastAttemptAt) VALUES (?,?,?)
      ON CONFLICT(campaignId,accountId) DO UPDATE SET lastAttemptAt=excluded.lastAttemptAt`)
      .run(candidate.campaignId, candidate.accountId, time);
    console.log(`[claimer] claimed delivery ${candidate.id} (campaign ${candidate.campaignId})`);
    db.prepare("UPDATE deliveries SET status='claimed',attempts=attempts+1,claimedAt=?,error=NULL WHERE id=?").run(time, candidate.id);
    return db.prepare("SELECT d.id,d.tenantId,d.campaignId,d.accountId,d.chatId,d.attempts,c.postRevision,c.message,c.messageEntities,c.sourceChatId,c.sourceMessageId,c.forwardMessageId,c.keepForwardOrigin,c.inlineMode,c.contentKind,c.richContent,c.richMessage,c.inlineOptions,c.groupCooldownSeconds,c.accountCooldownSeconds,g.messageOverride,t.tierCode,t.productId,? AS telegramUserId FROM deliveries d JOIN campaigns c ON c.id=d.campaignId JOIN groups g ON g.tenantId=d.tenantId AND g.accountId=d.accountId AND g.chatId=d.chatId JOIN tenants t ON t.tenantId=d.tenantId WHERE d.id=?")
      .get(candidate.telegramUserId, candidate.id) as Delivery;
  }).immediate();
}

function retrySeconds(error: unknown, attempts: number): number | null {
  const message = String(error);
  if (/timeout|network|\bconnection\b|\bECONN[A-Z_]*\b|\bEPIPE\b|socket|worker.*unavailable|worker.*exited|\b5\d\d\b|INTERNAL/i.test(message))
    return Math.min(3600, 5 * 2 ** Math.min(attempts - 1, 9)) + Math.floor(Math.random() * 5);
  return null;
}

async function deliver(db: Database.Database, d: Delivery, getAdapter: (tenantId: string, accountId: string) => TelegramAdapter): Promise<boolean> {
  try {
    const allowed = db.prepare(`SELECT 1 FROM accounts a JOIN tenants t ON t.tenantId=a.tenantId
      LEFT JOIN localUsers u ON u.tenantId=a.tenantId WHERE a.tenantId=? AND a.accountId=?
      AND a.status='active' AND a.session IS NOT NULL AND a.telegramUserId=? AND t.state='active' AND t.runtime='service'
      AND COALESCE(t.suspendReason,'')!='blocked' AND (u.blocked IS NULL OR u.blocked=0)`)
      .get(d.tenantId, d.accountId, d.telegramUserId);
    if (!allowed) {
      db.prepare("UPDATE deliveries SET status='skipped',error='sender account unavailable',claimedAt=NULL WHERE id=? AND status='claimed'").run(d.id);
      return false;
    }
    const override = tierRank(d.tierCode) >= 1 ? d.messageOverride : null;
    const entities = JSON.parse(d.messageEntities || "[]") as Array<Record<string, unknown>>;
    const hasCustomEmoji = entities.some((entity) => entity.type === "custom_emoji");
    if (!override && (d.productId === "ads-standalone" || d.keepForwardOrigin)) {
      const issue = standalonePostingIssue(d.tierCode, d, config.botUsername);
      if (issue) throw new Error(issue);
    }
    if (override) await getAdapter(d.tenantId, d.accountId).sendMessage(d.chatId, override, []);
    else if (d.keepForwardOrigin && d.sourceChatId && d.forwardMessageId) {
      await getAdapter(d.tenantId, d.accountId).forwardMessage(d.chatId, d.sourceChatId, d.forwardMessageId);
    }
    else if (d.productId === "ads-standalone" || d.tierCode === "free" ? tierRank(d.tierCode) === 0 : !!d.inlineMode) {
      if (!config.botUsername) throw new Error("Inline delivery needs ADS_BOT_USERNAME.");
      await getAdapter(d.tenantId, d.accountId).sendInline(d.chatId, `campaign:${d.campaignId}`);
    }
    else if (d.sourceChatId && d.sourceMessageId) {
      const adapter = getAdapter(d.tenantId, d.accountId);
      try {
        await adapter.copyMessage(d.chatId, d.sourceChatId, d.sourceMessageId, hasCustomEmoji);
      } catch (error) {
        if (d.contentKind !== "text" || !/Chat to forward messages from not found/i.test(String(error))) throw error;
        await adapter.sendMessage(d.chatId, d.message, entities);
      }
    }
    else if (d.contentKind === "text" || (d.contentKind === "legacy" && d.message !== "[Telegram media or rich message]")) await getAdapter(d.tenantId, d.accountId).sendMessage(d.chatId, d.message, entities);
    else throw new Error("Campaign content has no reusable inline result or archive copy");
    const time = now();
    db.transaction(() => {
      db.prepare("UPDATE deliveries SET status='sent',sentAt=?,claimedAt=NULL WHERE id=? AND status='claimed'").run(time, d.id);
      db.prepare("UPDATE groups SET lastSentAt=?,updatedAt=? WHERE tenantId=? AND accountId=? AND chatId=?").run(time, time, d.tenantId, d.accountId, d.chatId);
      recordSenderSuccess(db, d.telegramUserId, d.chatId, time, d.accountCooldownSeconds, d.groupCooldownSeconds);
    })();
    return true;
  } catch (error) {
    const unauthorizedSession = String(error).includes("Telegram session is not authorized. Reconnect this sender account.");
    db.transaction(() => {
      const safety = recordSenderFailure(db, d.telegramUserId, d.chatId, now(), error);
      const delay = safety.handled ? null : retrySeconds(error, d.attempts);
      let retryAt = safety.retryAt ?? (delay === null ? null : new Date(Date.now() + delay * 1000).toISOString());
      if (!safety.handled && d.sourceChatId && /PARTICIPANT_ID_INVALID|(?:sender cannot read|unavailable to this sender).*archiv|archived forward is unavailable|banned this sender from the archive/i.test(String(error))) {
        const sourceRetry = new Date(Date.now() + 30 * 60_000).toISOString();
        db.prepare(`INSERT INTO campaignSourceBackoff(campaignId,accountId,postRevision,retryAt)
          SELECT c.id,a.accountId,c.postRevision,? FROM campaigns c JOIN accounts a ON a.tenantId=c.tenantId
          WHERE c.id=? AND a.accountId=? AND c.postRevision=?
          ON CONFLICT(campaignId,accountId) DO UPDATE SET postRevision=excluded.postRevision,retryAt=excluded.retryAt`)
          .run(sourceRetry, d.campaignId, d.accountId, d.postRevision);
        // The campaign-wide source delay also covers this job. Editing the post clears it by revision.
        retryAt = now();
      }
      db.prepare("UPDATE deliveries SET status=?,nextAttemptAt=?,claimedAt=NULL,error=? WHERE id=? AND status='claimed'")
        .run(retryAt ? "retry" : "failed", retryAt, String(error).slice(0, 500), d.id);
      if (unauthorizedSession)
        db.prepare("UPDATE accounts SET status='logged_out',session=NULL,updatedAt=? WHERE tenantId=? AND accountId=? AND status='active'")
          .run(now(), d.tenantId, d.accountId);
      if (String(error).includes("needs Premium to send custom emoji")) {
        const hold = db.prepare(`INSERT OR IGNORE INTO campaignSenderHolds (tenantId,campaignId,accountId)
          SELECT tenantId,id,? FROM campaigns WHERE tenantId=? AND id=? AND postRevision=?
          AND EXISTS (SELECT 1 FROM accounts WHERE tenantId=? AND accountId=?)`)
          .run(d.accountId, d.tenantId, d.campaignId, d.postRevision, d.tenantId, d.accountId);
        if (hold.changes) db.prepare(`UPDATE deliveries SET status='skipped',nextAttemptAt=NULL,error=?
          WHERE campaignId=? AND accountId=? AND status IN ('pending','retry')
          AND NOT EXISTS (SELECT 1 FROM groups g JOIN tenants t ON t.tenantId=g.tenantId
            WHERE g.tenantId=deliveries.tenantId AND g.accountId=deliveries.accountId AND g.chatId=deliveries.chatId
            AND t.tierCode IN ('pro','business') AND COALESCE(g.messageOverride,'')!='')`)
          .run("Sender needs Telegram Premium for this post", d.campaignId, d.accountId);
      }
    })();
    return false;
  }
}

export async function runSchedulerOnce(db: Database.Database, getAdapter: (tenantId: string, accountId: string) => TelegramAdapter = (tenantId, accountId) => adapterFor(db, tenantId, accountId)): Promise<number> {
  planDeliveries(db);
  db.prepare("UPDATE deliveries SET status='retry',nextAttemptAt=?,claimedAt=NULL WHERE status='claimed' AND claimedAt<?")
    .run(now(), new Date(Date.now() - LEASE_MS).toISOString());
  const jobs: Delivery[] = [];
  for (let i = 0; i < config.deliveryConcurrency * 4 && jobs.length < config.deliveryConcurrency; i += 1) {
    const job = claimDelivery(db);
    if (!job) break;
    if (job !== "deferred") jobs.push(job);
  }
  const results = await Promise.allSettled(jobs.map((job) => deliver(db, job, getAdapter)));
  return results.filter((result) => result.status === "fulfilled" && result.value).length;
}

export function startDeliveryPump(db: Database.Database, getAdapter: (tenantId: string, accountId: string) => TelegramAdapter, intervalMs: number): () => void {
  let active = 0;
  let planningAt = 0;
  let pumping = false;
  let stopped = false;
  const pump = () => {
    if (stopped || pumping) return;
    pumping = true;
    try {
      if (Date.now() - planningAt >= intervalMs) {
        planDeliveries(db);
        db.prepare("UPDATE deliveries SET status='retry',nextAttemptAt=?,claimedAt=NULL WHERE status='claimed' AND claimedAt<?")
          .run(now(), new Date(Date.now() - LEASE_MS).toISOString());
        planningAt = Date.now();
      }
      let skipped = 0;
      while (active < config.deliveryConcurrency && skipped < config.deliveryConcurrency * 4) {
        const job = claimDelivery(db);
        if (!job) break;
        if (job === "deferred") { skipped += 1; continue; }
        active += 1;
        void deliver(db, job, getAdapter)
          .catch((error) => console.error(`ads delivery ${job.id} failed: ${String(error)}`))
          .finally(() => { active -= 1; if (!stopped) setImmediate(pump); });
      }
    } catch (error) { console.error(`ads scheduler pump failed: ${String(error)}`); }
    finally { pumping = false; }
  };
  const timer = setInterval(pump, intervalMs);
  timer.unref();
  pump();
  return () => { stopped = true; clearInterval(timer); };
}
