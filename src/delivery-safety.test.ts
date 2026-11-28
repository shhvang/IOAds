import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { now, openDb } from "./db.js";
import { runAdminBroadcastOnce } from "./services/admin.js";
import { runSchedulerOnce } from "./services/scheduler.js";
import { FakeTelegramAdapter } from "./telegram.js";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const start = Date.parse("2026-01-01T00:00:00.000Z");
mock.timers.enable({ apis: ["Date"], now: start });
const dir = mkdtempSync(join(tmpdir(), "ioads-pacing-"));
const file = join(dir, "ads.db");
let db = openDb(file);
const safetyTime = (sender: number) => db.prepare("SELECT sendAfter,holdReason FROM senderDeliveryState WHERE telegramUserId=?").get(sender) as { sendAfter: string; holdReason: string | null };
const advance = (ms: number) => mock.timers.tick(ms);
const addSender = (tenant: string, account: string, sender: number) => {
  db.prepare(`INSERT INTO tenants(tenantId,productId,ownerId,state,tierCode,runtime,version,trial,limits,config,updatedAt,appliedAt)
    VALUES (?,'ads',1,'active','business','service',1,0,'{"dailyMessages":10000}','{}',?,?)`).run(tenant, now(), now());
  db.prepare(`INSERT INTO accounts(accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt)
    VALUES (?,?,1,?,'fake','active',?,?)`).run(account, tenant, sender, now(), now());
};
const addGroup = (tenant: string, account: string, chat: string) => db.prepare(`INSERT INTO groups
  (tenantId,accountId,chatId,title,enabled,chatKind,createdAt,updatedAt) VALUES (?,?,?,'Group',1,'group',?,?)`)
  .run(tenant, account, chat, now(), now());
const addCampaign = (tenant: string, account: string, message: string, chat?: string) => {
  const id = db.prepare(`INSERT INTO campaigns(tenantId,name,senderAccountId,message,status,intervalSeconds,createdAt,updatedAt)
    VALUES (?, ?, ?, ?, 'scheduled',300,?,?)`).run(tenant, message, account, message, now(), now()).lastInsertRowid;
  db.prepare(`INSERT INTO campaignTargets(campaignId,tenantId,accountId,chatId,createdAt,updatedAt)
    SELECT ?,tenantId,accountId,chatId,?,? FROM groups WHERE tenantId=? AND accountId=? AND (? IS NULL OR chatId=?)`)
    .run(id, now(), now(), tenant, account, chat ?? null, chat ?? null);
  return id;
};

try {
  addSender("large", "main", 11);
  for (let n = 0; n < 200; n += 1) addGroup("large", "main", String(-1000 - n));
  const first = addCampaign("large", "main", "First");
  const second = addCampaign("large", "main", "Second");
  const adapter = new FakeTelegramAdapter();
  const run = () => runSchedulerOnce(db, () => adapter);

  assert.equal(await run(), 1);
  assert.equal(await run(), 0);
  db.close();
  db = openDb(file);
  advance(minute - 1);
  assert.equal(await run(), 0);
  advance(1);
  assert.equal(await run(), 1);
  assert.equal(adapter.sent[0]?.message, "First");
  assert.equal(adapter.sent[1]?.message, "Second");
  assert.notEqual(adapter.sent[0]?.chatId, adapter.sent[1]?.chatId);

  for (let attempts = 2; attempts < 120; attempts += 1) {
    advance(Date.parse(safetyTime(11).sendAfter) - Date.now());
    assert.equal(await run(), 1);
    if (attempts === 29) {
      assert.equal(Date.parse(safetyTime(11).sendAfter), start + hour);
      assert.equal(await run(), 0);
    }
  }
  assert.equal(Date.parse(safetyTime(11).sendAfter), start + day);
  assert.equal((db.prepare("SELECT COUNT(*) FROM deliveries").pluck().get()), 400);
  advance(start + day - Date.now() - 1);
  assert.equal(await run(), 0);
  advance(1);

  // Most recent rounds are coalesced while the initial fanout is unfinished.
  db.prepare("UPDATE campaigns SET nextRunAt='2099-01-01T00:00:00.000Z' WHERE id IN (?,?)").run(first, second);
  const nextGroup = db.prepare(`SELECT MIN(COALESCE(p.sendAfter,?)) FROM deliveries d
    LEFT JOIN senderGroupPacing p ON p.telegramUserId=11 AND p.chatId=d.chatId WHERE d.status='pending'`).pluck();
  for (let attempts = 120; attempts < 400; attempts += 1) {
    const next = Math.max(Date.parse(safetyTime(11).sendAfter), Date.parse(nextGroup.get(now()) as string));
    advance(Math.max(0, next - Date.now()));
    assert.equal(await run(), 1);
  }
  assert.deepEqual(db.prepare("SELECT campaignId,COUNT(*) AS sent,COUNT(DISTINCT chatId) AS groups FROM deliveries WHERE status='sent' GROUP BY campaignId").all(), [
    { campaignId: first, sent: 200, groups: 200 }, { campaignId: second, sent: 200, groups: 200 },
  ]);

  addSender("primary", "sender", 21);
  addSender("linked", "alias", 21);
  addSender("other", "other", 22);
  addGroup("primary", "sender", "-9001");
  addGroup("linked", "alias", "-9002");
  addGroup("other", "other", "-9003");
  const primary = addCampaign("primary", "sender", "Slow mode");
  const linked = addCampaign("linked", "alias", "Linked");
  addCampaign("other", "other", "Other");
  adapter.sendMessage = async (chatId, message) => {
    if (chatId === "-9001") throw new Error("Telegram 420: SLOWMODE_WAIT_172800");
    adapter.sent.push({ chatId, message });
  };
  const beforeSlowMode = Date.now();
  assert.equal(await run(), 1);
  assert.equal(db.prepare("SELECT nextAttemptAt FROM deliveries WHERE campaignId=?").pluck().get(primary), new Date(beforeSlowMode + 2 * day + 1000).toISOString());
  advance(minute);
  assert.equal(await run(), 1);
  assert.equal(adapter.sent.at(-1)?.message, "Linked");
  db.prepare("UPDATE campaigns SET nextRunAt='2099-01-01T00:00:00.000Z' WHERE tenantId IN ('linked','other')").run();
  addGroup("primary", "sender", "-9004");
  const broadcast = db.prepare(`INSERT INTO adminBroadcasts(audience,status,sourceChatId,sourceMessageId,message,contentKind,createdAt)
    VALUES (3,'running','archive',1,'Notice','text',?)`).run(now()).lastInsertRowid;
  db.prepare(`INSERT INTO adminBroadcastTargets(broadcastId,kind,tenantId,accountId,chatId,status)
    VALUES (?,'userbot','primary','sender','-9004','pending')`).run(broadcast);
  const admin = () => runAdminBroadcastOnce(db, async () => assert.fail("unexpected bot job"), () => adapter);
  assert.equal(await admin(), 0);
  advance(minute);
  adapter.sendMessage = async () => { throw new Error("TDLibError: 429 Too Many Requests: retry after 172801"); };
  const beforeFlood = Date.now();
  assert.equal(await admin(), 1);
  assert.equal(Date.parse(safetyTime(21).sendAfter), beforeFlood + 172802_000);
  db.prepare("UPDATE campaigns SET nextRunAt=NULL WHERE id=?").run(linked);
  advance(2 * day + 1000);
  assert.equal(await run(), 0);
  assert.equal(await admin(), 0);
  advance(1000);
  adapter.sendMessage = async () => { throw new Error("Telegram 420: FROZEN_METHOD_INVALID"); };
  assert.equal(await admin(), 1);
  assert.match(safetyTime(21).holdReason ?? "", /FROZEN_METHOD_INVALID/);
  db.close();
  db = openDb(file);
  advance(7 * day);
  adapter.sendMessage = async () => { assert.fail("held accounts must have no sends"); };
  assert.equal(await run(), 0);
  assert.equal(await admin(), 0);
  assert.equal(db.prepare("SELECT COUNT(*) FROM deliveries WHERE campaignId=? AND status='retry'").pluck().get(primary), 1);
  assert.equal(db.prepare("SELECT COUNT(*) FROM deliveries WHERE campaignId=? AND status='pending'").pluck().get(linked), 1);
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  mock.timers.reset();
}
console.log("delivery safety: 200-group campaigns, rolling budgets, slow mode, flood waits, and account holds pass");
