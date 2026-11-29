import assert from "node:assert/strict";
import { openDb, now } from "./db.js";
import { config } from "./config.js";
import { FakeTelegramAdapter } from "./telegram.js";
import { addTarget as addCampaignTarget, campaignAudience, createCampaign, saveCampaignPost, setCampaignStatus, updateCampaign } from "./services/campaigns.js";
import { runSchedulerOnce as runPacedScheduler } from "./services/scheduler.js";
import { tierLimits } from "./services/plans.js";
import { enforceTenantLimits } from "./services/limits.js";
import { inlineResults } from "./inline.js";

// The content and scheduling flows below fast-forward through the shared delivery pacing.
const runSchedulerOnce: typeof runPacedScheduler = (db, getAdapter) => {
  db.exec(`DELETE FROM senderDeliveryState; DELETE FROM senderGroupPacing; DELETE FROM senderDeliveryAttempts;
    UPDATE deliveries SET sentAt='2000-01-01T00:00:00.000Z' WHERE status='sent';`);
  return runPacedScheduler(db, getAdapter);
};

config.deliveryConcurrency = 16;
const db = openDb(":memory:");
const time = now();
db.prepare("INSERT INTO tenants (tenantId,productId,ownerId,state,tierCode,runtime,version,trial,limits,config,updatedAt,appliedAt) VALUES ('large','ads',1,'active','business','service',1,0,?,'{}',?,?)")
  .run(JSON.stringify({ accounts: 10, groups: 1000, campaigns: 100, targets: 1000, dailyMessages: 10000 }), time, time);
db.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt) VALUES ('sender','large',1,2,'fake','active',?,?)")
  .run(time, time);
const created = createCampaign(db, "large", { name: "many groups", message: "hello", senderAccountId: "sender", intervalSeconds: 300 }) as { id: number };
const addGroup = db.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,enabled,chatKind,createdAt,updatedAt) VALUES ('large','sender',?,?,1,'group',?,?)");
const addTarget = db.prepare("INSERT INTO campaignTargets (campaignId,tenantId,accountId,chatId,createdAt,updatedAt) VALUES (?,'large','sender',?,?,?)");
for (let i = 0; i < 35; i += 1) {
  const chatId = `-${1000 + i}`;
  addGroup.run(chatId, `Group ${i}`, time, time);
  addTarget.run(created.id, chatId, time, time);
}
setCampaignStatus(db, "large", created.id, "scheduled");
const adapter = new FakeTelegramAdapter();
for (let i = 0; i < 35; i += 1) await runSchedulerOnce(db, () => adapter);
assert.equal(adapter.sent.length, 35);
assert.equal(new Set(adapter.sent.map((item) => item.chatId)).size, 35);
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status='sent'").get() as { n: number }).n, 35);
db.prepare("UPDATE campaigns SET accountCooldownSeconds=3600,nextRunAt='2000-01-01T00:00:00.000Z' WHERE id=?").run(created.id);
assert.equal(await runSchedulerOnce(db, () => adapter), 1);
assert.equal(await runPacedScheduler(db, () => adapter), 0);
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE campaignId=? AND status='pending'").get(created.id) as { n: number }).n, 34);

db.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt) VALUES ('flaky','large',1,3,'fake','active',?,?)")
  .run(time, time);
db.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,enabled,chatKind,createdAt,updatedAt) VALUES ('large','flaky','-999','Flaky',1,'group',?,?)").run(time, time);
const retryCampaign = createCampaign(db, "large", { name: "retry", message: "retry me", senderAccountId: "flaky", intervalSeconds: 300 }) as { id: number };
db.prepare("INSERT INTO campaignTargets (campaignId,tenantId,accountId,chatId,createdAt,updatedAt) VALUES (?,'large','flaky','-999',?,?)")
  .run(retryCampaign.id, time, time);
setCampaignStatus(db, "large", retryCampaign.id, "scheduled");
let failures = 1;
const flaky = new FakeTelegramAdapter();
flaky.sendMessage = async (chatId, message) => {
  if (failures--) throw new Error("network connection lost");
  flaky.sent.push({ chatId, message });
};
await runSchedulerOnce(db, (_tenant, accountId) => accountId === "flaky" ? flaky : adapter);
assert.equal((db.prepare("SELECT status FROM deliveries WHERE campaignId=?").get(retryCampaign.id) as { status: string }).status, "retry");
db.prepare("UPDATE deliveries SET nextAttemptAt='2000-01-01T00:00:00.000Z' WHERE campaignId=?").run(retryCampaign.id);
await runSchedulerOnce(db, (_tenant, accountId) => accountId === "flaky" ? flaky : adapter);
assert.equal((db.prepare("SELECT status FROM deliveries WHERE campaignId=?").get(retryCampaign.id) as { status: string }).status, "sent");

// One campaign can deliver the same group through two accounts, while each account keeps its own selection.
db.prepare("UPDATE campaigns SET status='paused' WHERE id=?").run(created.id);
db.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,enabled,chatKind,createdAt,updatedAt) VALUES ('large','sender','-999','Shared',1,'group',?,?)").run(time, time);
const shared = createCampaign(db, "large", { name: "per account", message: "same campaign", senderAccountId: "sender", intervalSeconds: 300 }) as { id: number };
await addCampaignTarget(db, "large", shared.id, "-999", "sender");
await addCampaignTarget(db, "large", shared.id, "-999", "flaky");
await addCampaignTarget(db, "large", shared.id, "-1000", "sender");
setCampaignStatus(db, "large", shared.id, "scheduled");
const primaryAdapter = new FakeTelegramAdapter();
const secondaryAdapter = new FakeTelegramAdapter();
for (let i = 0; i < 3; i += 1) await runSchedulerOnce(db, (_tenant, accountId) => accountId === "sender" ? primaryAdapter : secondaryAdapter);
assert.deepEqual(primaryAdapter.sent.map((item) => item.chatId).sort(), ["-1000", "-999"]);
assert.deepEqual(secondaryAdapter.sent.map((item) => item.chatId), ["-999"]);
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE campaignId=? AND status='sent'").get(shared.id) as { n: number }).n, 3);
db.prepare("UPDATE campaigns SET contentKind='media',sourceChatId=NULL,sourceMessageId=NULL,inlineMode=0,nextRunAt='2000-01-01T00:00:00.000Z' WHERE id=?").run(shared.id);
assert.equal(await runSchedulerOnce(db, (_tenant, accountId) => accountId === "sender" ? primaryAdapter : secondaryAdapter), 0);
assert.equal(await runSchedulerOnce(db, (_tenant, accountId) => accountId === "sender" ? primaryAdapter : secondaryAdapter), 0);
assert.equal(primaryAdapter.sent.length, 2);
assert.equal(secondaryAdapter.sent.length, 1);
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE campaignId=? AND status='failed'").get(shared.id) as { n: number }).n, 3);

// An unsupported archived post holds only its sender and keeps all selections.
db.prepare("UPDATE campaigns SET contentKind='media',sourceChatId='-101',sourceMessageId=88,nextRunAt='2000-01-01T00:00:01.000Z' WHERE id=?").run(shared.id);
primaryAdapter.copyMessage = async () => { throw new Error("Connected Telegram account needs Premium to send custom emoji in this post."); };
const adapterForSender = (_tenant: string, accountId: string) => accountId === "sender" ? primaryAdapter : secondaryAdapter;
assert.equal(await runSchedulerOnce(db, adapterForSender), 1);
assert.deepEqual(campaignAudience(db, "large", shared.id), [
  { campaignId: shared.id, accountId: "flaky", selected: 1, ready: 1, premiumRequired: 0 },
  { campaignId: shared.id, accountId: "sender", selected: 2, ready: 0, premiumRequired: 1 },
]);
assert.equal(await runSchedulerOnce(db, adapterForSender), 0);
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE campaignId=? AND status='skipped'").get(shared.id) as { n: number }).n, 1);
saveCampaignPost(db, "large", { name: "Replacement", message: "👋 fallback text", messageEntities: "[]",
  sourceChatId: null, sourceMessageId: null, richMessage: null, richContent: null, inlineOptions: "{}", contentKind: "text", inlineMode: 0 }, "sender", shared.id);
assert.equal(campaignAudience(db, "large", shared.id).reduce((sum, item) => sum + item.ready, 0), 3);
db.prepare("UPDATE campaigns SET nextRunAt='2000-01-01T00:00:02.000Z' WHERE id=?").run(shared.id);
assert.equal(await runSchedulerOnce(db, adapterForSender), 2);
assert.equal(await runSchedulerOnce(db, adapterForSender), 1);
assert.equal(primaryAdapter.sent.at(-1)?.message, "👋 fallback text");
db.close();
// Standalone posting follows the current plan even when a saved campaign has an older mode.
const planDb = openDb(":memory:");
const previousBotUsername = config.botUsername;
config.botUsername = "ioads_test_bot";
planDb.prepare("INSERT INTO tenants (tenantId,productId,ownerId,state,tierCode,runtime,version,trial,limits,config,updatedAt,appliedAt) VALUES ('ads:42','ads-standalone',42,'active','free','service',1,0,?,'{}',?,?)")
  .run(JSON.stringify(tierLimits("free")), time, time);
planDb.prepare("INSERT INTO localUsers (telegramId,tenantId,tierCode,forceJoined,createdAt,updatedAt) VALUES (42,'ads:42','free',1,?,?)").run(time, time);
planDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt) VALUES ('plan-sender','ads:42',42,43,'fake','active',?,?)").run(time, time);
planDb.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,enabled,chatKind,createdAt,updatedAt) VALUES ('ads:42','plan-sender','-4242','Plan group',1,'group',?,?)").run(time, time);
const planCampaign = createCampaign(planDb, "ads:42", { name: "Plan mode", message: "The post", senderAccountId: "plan-sender", intervalSeconds: 300 }) as { id: number };
await addCampaignTarget(planDb, "ads:42", planCampaign.id, "-4242");
setCampaignStatus(planDb, "ads:42", planCampaign.id, "scheduled");
const planAdapter = new FakeTelegramAdapter();
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.deepEqual(planAdapter.inlineSent, [{ chatId: "-4242", query: `campaign:${planCampaign.id}` }]);
planDb.prepare("UPDATE tenants SET tierCode='pro',limits=? WHERE tenantId='ads:42'").run(JSON.stringify(tierLimits("pro")));
planDb.prepare("UPDATE localUsers SET tierCode='pro' WHERE tenantId='ads:42'").run();
planDb.prepare("UPDATE campaigns SET inlineMode=1,nextRunAt='2000-01-01T00:00:00.000Z' WHERE id=?").run(planCampaign.id);
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.deepEqual(planAdapter.sent, [{ chatId: "-4242", message: "The post" }]);
assert.equal(planAdapter.inlineSent.length, 1);
saveCampaignPost(planDb, "ads:42", {
  name: "Updated post", message: "Updated post", messageEntities: "[]", sourceChatId: null, sourceMessageId: null,
  richMessage: null, richContent: null, inlineOptions: "{}", contentKind: "text", inlineMode: 0,
}, "plan-sender", planCampaign.id);
planDb.prepare("UPDATE campaigns SET nextRunAt='2000-01-02T00:00:00.000Z' WHERE id=?").run(planCampaign.id);
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.equal(planAdapter.sent.at(-1)?.message, "Updated post");
planDb.prepare("UPDATE tenants SET tierCode='free',limits=? WHERE tenantId='ads:42'").run(JSON.stringify(tierLimits("free")));
planDb.prepare("UPDATE localUsers SET tierCode='free' WHERE tenantId='ads:42'").run();
planDb.prepare("UPDATE campaigns SET inlineMode=0,nextRunAt='2000-01-03T00:00:00.000Z' WHERE id=?").run(planCampaign.id);
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.equal(planAdapter.inlineSent.length, 2);
planDb.prepare("UPDATE tenants SET tierCode='pro',limits=? WHERE tenantId='ads:42'").run(JSON.stringify(tierLimits("pro")));
planDb.prepare("UPDATE localUsers SET tierCode='pro' WHERE tenantId='ads:42'").run();
planDb.prepare("UPDATE campaigns SET contentKind='rich',richContent='{}',sourceChatId=NULL,sourceMessageId=NULL,status='scheduled' WHERE id=?").run(planCampaign.id);
enforceTenantLimits(planDb, "ads:42");
assert.equal((planDb.prepare("SELECT status FROM campaigns WHERE id=?").get(planCampaign.id) as { status: string }).status, "paused");
assert.throws(() => setCampaignStatus(planDb, "ads:42", planCampaign.id, "scheduled"), /archive copy/);

const setForwardOrigin = (enabled: boolean) => updateCampaign(planDb, "ads:42", planCampaign.id, { keepForwardOrigin: enabled });
assert.throws(() => setForwardOrigin(true), /Forward the original/);
const forwardedPost = {
  name: "Forwarded post", message: "Forwarded post", messageEntities: "[]", sourceChatId: "-1001234567890",
  sourceMessageId: 10, forwardMessageId: 11, richMessage: null, richContent: null,
  inlineOptions: "{}", contentKind: "text" as const, inlineMode: 0,
};
saveCampaignPost(planDb, "ads:42", forwardedPost, "plan-sender", planCampaign.id);
setCampaignStatus(planDb, "ads:42", planCampaign.id, "scheduled");
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.equal(planAdapter.sent.at(-1)?.message, "[copied message]");
setForwardOrigin(true);
let forwardArgs: [string, string, number] | undefined;
planAdapter.forwardMessage = async (...args) => { forwardArgs = args; };
const nextPlanRound = (date: string) => planDb.prepare("UPDATE campaigns SET nextRunAt=? WHERE id=?").run(date, planCampaign.id);
nextPlanRound("2000-02-01T00:00:00.000Z");
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.deepEqual(forwardArgs, ["-4242", forwardedPost.sourceChatId, forwardedPost.forwardMessageId]);
planAdapter.forwardMessage = async () => { throw new Error("Chat to forward messages from not found"); };
const sentBeforeFailure = planAdapter.sent.length;
nextPlanRound("2000-02-02T00:00:00.000Z");
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 0);
assert.equal(planAdapter.sent.length, sentBeforeFailure);
assert.equal((planDb.prepare("SELECT status FROM deliveries ORDER BY id DESC LIMIT 1").get() as { status: string }).status, "failed");
planDb.prepare("UPDATE groups SET messageOverride='Group override' WHERE tenantId='ads:42'").run();
nextPlanRound("2000-02-03T00:00:00.000Z");
assert.equal(await runSchedulerOnce(planDb, () => planAdapter), 1);
assert.equal(planAdapter.sent.at(-1)?.message, "Group override");
planDb.prepare("UPDATE tenants SET tierCode='free',limits=? WHERE tenantId='ads:42'").run(JSON.stringify(tierLimits("free")));
enforceTenantLimits(planDb, "ads:42");
assert.equal((planDb.prepare("SELECT status FROM campaigns WHERE id=?").get(planCampaign.id) as { status: string }).status, "paused");
assert.throws(() => setCampaignStatus(planDb, "ads:42", planCampaign.id, "scheduled"), /requires Pro or Business/);
setForwardOrigin(false);
assert.throws(() => setForwardOrigin(true), /requires Pro or Business/);
planDb.prepare("UPDATE tenants SET tierCode='pro',limits=? WHERE tenantId='ads:42'").run(JSON.stringify(tierLimits("pro")));
setForwardOrigin(true);
updateCampaign(planDb, "ads:42", planCampaign.id, { message: "Plain replacement" });
assert.deepEqual(planDb.prepare("SELECT keepForwardOrigin,forwardMessageId,sourceMessageId FROM campaigns WHERE id=?").get(planCampaign.id),
  { keepForwardOrigin: 0, forwardMessageId: null, sourceMessageId: null });

const rentalDb = openDb(":memory:");
rentalDb.prepare("INSERT INTO tenants (tenantId,productId,ownerId,state,tierCode,runtime,version,trial,limits,config,updatedAt,appliedAt) VALUES ('rental-free','ads',80,'active','free','service',1,0,?,'{}',?,?)")
  .run(JSON.stringify(tierLimits("free")), time, time);
rentalDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt) VALUES ('rental-sender','rental-free',80,81,'fake','active',?,?)").run(time, time);
rentalDb.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,enabled,chatKind,createdAt,updatedAt) VALUES ('rental-free','rental-sender','-8080','Rental group',1,'group',?,?)").run(time, time);
const rentalCampaign = createCampaign(rentalDb, "rental-free", { name: "Rental Free", message: "A rented post", senderAccountId: "rental-sender", intervalSeconds: 300 }) as { id: number };
await addCampaignTarget(rentalDb, "rental-free", rentalCampaign.id, "-8080");
setCampaignStatus(rentalDb, "rental-free", rentalCampaign.id, "scheduled");
assert.equal(inlineResults(rentalDb, 81, `campaign:${rentalCampaign.id}`, config.botUsername).length, 1);
const rentalAdapter = new FakeTelegramAdapter();
assert.equal(await runSchedulerOnce(rentalDb, () => rentalAdapter), 1);
assert.deepEqual(rentalAdapter.inlineSent, [{ chatId: "-8080", query: `campaign:${rentalCampaign.id}` }]);
assert.equal(rentalAdapter.sent.length, 0);
rentalAdapter.sendInline = async () => { throw new Error("Telegram session is not authorized. Reconnect this sender account."); };
rentalDb.prepare("UPDATE campaigns SET nextRunAt='2000-01-01T00:00:00.000Z' WHERE id=?").run(rentalCampaign.id);
assert.equal(await runSchedulerOnce(rentalDb, () => rentalAdapter), 0);
assert.deepEqual(rentalDb.prepare("SELECT status,session FROM accounts WHERE accountId='rental-sender'").get(), { status: "logged_out", session: null });
assert.equal((rentalDb.prepare("SELECT status FROM deliveries WHERE campaignId=? ORDER BY id DESC LIMIT 1").get(rentalCampaign.id) as { status: string }).status, "failed");
assert.equal(await runSchedulerOnce(rentalDb, () => rentalAdapter), 0);
rentalDb.close();
config.botUsername = previousBotUsername;
planDb.close();
console.log("scheduler: complete fanout, cooldown, and retry pass");
