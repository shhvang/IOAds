import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { now, openDb } from "./db.js";
import { config } from "./config.js";
import { applyDesired, getTenant } from "./rental/store.js";
import { tierRank } from "./services/plans.js";
import { setGroup, syncGroups } from "./services/groups.js";
import { createCampaign, addTarget, clearTargets, saveCampaignPost, selectAllTargets, setCampaignStatus } from "./services/campaigns.js";
import { describeLoginCode, FakeTelegramAdapter, standardEmojiCopy, withStandardEmoji } from "./telegram.js";
import type * as Td from "tdlib-types";
import { setAdapterForTest, loginStart, loginComplete, qrLoginStatus, resendLoginCode, cancelLogin, deleteAccount, canRestoreAccount, restoreAccount, logout } from "./services/account.js";
import { runSchedulerOnce as runPacedScheduler } from "./services/scheduler.js";
import { ownerAuth } from "./auth.js";
import { createApiRouter } from "./api.js";
import { bearerToken, secretMatches } from "./rental/contract.js";
import { storeControlBotToken } from "./rental/secrets.js";
import { rawAmount } from "./payments.js";
import { PLAN_PRICES, standalonePostingIssue, tierLimits } from "./services/plans.js";
import { productManifest } from "./rental/manifest.js";
import { parseLimits } from "./services/limits.js";
import { button, editRich, richHtml } from "./bot-ui.js";
import { cachedInlineMedia } from "./bot.js";
import { inlineResults, reusableRichMessage, textWithEntitiesHtml } from "./inline.js";
import { seal } from "./lib/crypto.js";
import { getTdlibInfo } from "prebuilt-tdlib";
import express from "express";
import type { AddressInfo } from "node:net";

// The content and scheduling flows below fast-forward through the shared delivery pacing.
const runSchedulerOnce: typeof runPacedScheduler = (db, getAdapter) => {
  db.exec(`DELETE FROM senderDeliveryState; DELETE FROM senderGroupPacing; DELETE FROM senderDeliveryAttempts;
    UPDATE deliveries SET sentAt='2000-01-01T00:00:00.000Z' WHERE status='sent';`);
  return runPacedScheduler(db, getAdapter);
};

const db = openDb(":memory:");
assert.equal(richHtml("<unsafe>&", [[button("Select all", "alltargets:1:0", "success")]]), "<p>&lt;unsafe&gt;&amp;</p><tg-button-row><tg-button type=\"callback_data\" data=\"alltargets:1:0\" style=\"success\">Select all</tg-button></tg-button-row>");
assert.match(richHtml("Groups", [[button("Back", "home", "link", "back")]]), /<tg-emoji emoji-id="5877629862306385808">◀️<\/tg-emoji> Back/);
const formatted: Td.formattedText = { _: "formattedText", text: "👋 Hello", entities: [
  { _: "textEntity", offset: 0, length: 2, type: { _: "textEntityTypeCustomEmoji", custom_emoji_id: "1234" } },
  { _: "textEntity", offset: 3, length: 5, type: { _: "textEntityTypeBold" } },
] };
const fallbackText = { ...formatted, entities: formatted.entities.slice(1) };
assert.deepEqual(withStandardEmoji(formatted), fallbackText);
assert.equal(formatted.entities.length, 2);
const preview: Td.linkPreviewOptions = { _: "linkPreviewOptions", is_disabled: true, url: "", force_small_media: false, force_large_media: false, show_above_text: false };
assert.deepEqual(standardEmojiCopy({ _: "messageText", text: formatted, link_preview_options: preview }, 10, 20), {
  _: "inputMessageText", text: fallbackText, link_preview_options: preview,
});
const archivedPhoto = { _: "messagePhoto", caption: formatted, show_caption_above_media: true } as Td.messagePhoto;
assert.deepEqual(standardEmojiCopy(archivedPhoto, 10, 20), {
  _: "inputMessageForwarded", from_chat_id: 10, message_id: 20,
  copy_options: { _: "messageCopyOptions", send_copy: true, replace_caption: true, new_caption: fallbackText, new_show_caption_above_media: true },
});
assert.match(richHtml("IOAds", [[{ text: "Open Mini App", web_app: { url: "https://example.com/mini" } }]]), /type="web_app" url="https:\/\/example.com\/mini"/);
let edits = 0, newMessages = 0;
await editRich({ chat: { id: 42 }, callbackQuery: { message: { message_id: 7 } }, api: { raw: {
  editMessageText: async () => { edits += 1; }, sendRichMessage: async () => { newMessages += 1; },
} } } as unknown as Parameters<typeof editRich>[0], "Updated screen");
assert.deepEqual({ edits, newMessages }, { edits: 1, newMessages: 0 });
await editRich({ chat: { id: 42 }, callbackQuery: { message: { message_id: 7 } }, api: { raw: {
  editMessageText: async () => { throw new Error("Bad Request: message is not modified"); },
  sendRichMessage: async () => { newMessages += 1; },
} } } as unknown as Parameters<typeof editRich>[0], "Updated screen");
assert.equal(newMessages, 0);
assert.equal(rawAmount("1000000", 6), 1);
assert.equal(rawAmount("999999", 6), 0.99);
assert.equal(Number.isNaN(rawAmount("not-a-number", 6)), true);
assert.deepEqual(["free", "pro", "business"].map((tier) => tierLimits(tier).dailyMessages), [2000, 5000, 15000]);
assert.deepEqual(["free", "pro", "business"].map((tier) => tierLimits(tier).accounts), [1, 5, 15]);
assert.deepEqual(["free", "pro", "business"].map((tier) => tierLimits(tier).campaigns), [1, 5, 20]);
assert.deepEqual(productManifest().tiers.map((tier) => [tier.code, (tier as typeof tier & { priceUsd: number }).priceUsd, tier.limits]),
  (["free", "pro", "business"] as const).map((tier) => [tier, PLAN_PRICES[tier], tierLimits(tier)]));
assert.equal(parseLimits({ ...tierLimits("pro"), campaigns: 100 }, "pro", true), null);
assert.equal(parseLimits({ ...tierLimits("pro"), campaigns: 100 }, "pro")?.campaigns, 100);
const richWithoutArchive = { message: "[Telegram rich message]", contentKind: "rich", richContent: "{}", richMessage: null, sourceChatId: null, sourceMessageId: null, inlineOptions: "{}" };
assert.equal(standalonePostingIssue("free", richWithoutArchive, "ioads_test_bot"), null);
assert.match(standalonePostingIssue("pro", richWithoutArchive, "ioads_test_bot") ?? "", /archive copy/);
assert.match(standalonePostingIssue("free", { ...richWithoutArchive, inlineOptions: '{"has_media_spoiler":true}' }, "ioads_test_bot") ?? "", /cannot be sent inline/);
assert.match(getTdlibInfo().version, /^1\.8\./);
const desired = { tenantId: "tenant-a", productId: "ads", ownerTelegramId: 42, state: "active", tierCode: "starter", runtime: "service", version: 1, trial: false, suspendReason: null, periodEnd: null, retainUntil: null, limits: {}, secretsFingerprint: null, expectData: false, config: {}, updatedAt: new Date().toISOString() } as const;
config.sessionEncryptionKey = "test-session-key";
config.telegramApiId = 1;
config.telegramApiHash = "test-api-hash";
assert.equal(applyDesired(db, desired), "apply");
assert.equal(applyDesired(db, { ...desired, version: 0 }), "stale");
assert.equal(tierRank("pro") > tierRank("starter"), true);
const accountId = "account-a";
db.prepare("INSERT INTO accounts (accountId, tenantId, ownerId, telegramUserId, session, status, createdAt, updatedAt) VALUES (?, ?, ?, 987654, ?, 'active', ?, ?)").run(accountId, "tenant-a", 42, "fake", new Date().toISOString(), new Date().toISOString());
db.prepare("INSERT INTO groups (tenantId, accountId, chatId, title, chatKind, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'group', ?, ?)").run("tenant-a", accountId, "-100123", "Group", new Date().toISOString(), new Date().toISOString());
setAdapterForTest("tenant-a", accountId, new FakeTelegramAdapter());
await assert.rejects(() => setGroup(db, "tenant-a", accountId, "-100123", true, "custom", tierRank("starter")));
await setGroup(db, "tenant-a", accountId, "-100123", true, undefined, tierRank("starter"));
const campaign = createCampaign(db, "tenant-a", { name: "Test", message: "default", senderAccountId: accountId, intervalSeconds: 300 });
await addTarget(db, "tenant-a", Number((campaign as { id: number }).id), "-100123");
setCampaignStatus(db, "tenant-a", Number((campaign as { id: number }).id), "scheduled");
const adapter = new FakeTelegramAdapter();
const sent = await runSchedulerOnce(db, (tenantId, selectedAccountId) => { assert.equal(tenantId, "tenant-a"); assert.equal(selectedAccountId, accountId); return adapter; });
assert.equal(sent, 1);
assert.equal(adapter.sent[0]?.message, "default");
assert.equal((db.prepare("SELECT status FROM deliveries LIMIT 1").get() as { status: string }).status, "sent");
const sourceCampaign = campaign as { id: number };
const originalBotUsername = config.botUsername;
config.botUsername = "ioads_test_bot";
assert.equal(inlineResults(db, 123456, "", config.botUsername).length, 1);
assert.equal(inlineResults(db, 123456, "search", config.botUsername)[0]?.id, "ioads-features");
const feature = inlineResults(db, 123456, "", config.botUsername)[0];
assert.equal(feature?.type, "article");
if (feature?.type === "article") {
  assert.equal(feature.reply_markup, undefined);
  assert.match(JSON.stringify(feature.input_message_content), /tg-button-row.*Open IOAds/);
  assert.doesNotMatch(JSON.stringify(feature.input_message_content), /6269269392949782410|📣/);
}
assert.deepEqual(inlineResults(db, 123456, `campaign:${sourceCampaign.id}`, config.botUsername), []);
assert.equal(inlineResults(db, 42, `campaign:${sourceCampaign.id}`, config.botUsername).length, 0);
db.prepare("UPDATE campaigns SET sourceChatId = ?, sourceMessageId = ?, nextRunAt = ? WHERE id = ?").run("archive", 9, "2000-01-01T00:00:00.000Z", sourceCampaign.id);
let copied: [string, string, number] | null = null;
adapter.copyMessage = async (chatId, sourceChatId, messageId) => { copied = [chatId, sourceChatId, messageId]; };
await runSchedulerOnce(db, () => adapter);
assert.deepEqual(copied, ["-100123", "archive", 9]);
const bold = { type: "bold", offset: 0, length: 6 };
db.prepare("UPDATE campaigns SET message=?,messageEntities=?,contentKind='text',nextRunAt=? WHERE id=?")
  .run("Format me", JSON.stringify([bold]), "2000-01-02T00:00:00.000Z", sourceCampaign.id);
adapter.copyMessage = async () => { throw new Error("TDLibError: 400 Chat to forward messages from not found"); };
let fallbackSent: { chatId: string; message: string; entities: Array<Record<string, unknown>> } | null = null;
const originalSendMessage = adapter.sendMessage.bind(adapter);
adapter.sendMessage = async (chatId, message, entities) => { fallbackSent = { chatId, message, entities: entities ?? [] }; await originalSendMessage(chatId, message, entities); };
assert.equal(await runSchedulerOnce(db, () => adapter), 1);
assert.deepEqual(fallbackSent, { chatId: "-100123", message: "Format me", entities: [bold] });
assert.equal((db.prepare("SELECT status FROM deliveries ORDER BY id DESC LIMIT 1").get() as { status: string }).status, "sent");
adapter.sendMessage = originalSendMessage;
db.prepare("UPDATE accounts SET telegramUserId = ? WHERE tenantId = ? AND accountId = ?").run(987654, "tenant-a", accountId);
assert.equal(inlineResults(db, 987654, `campaign:${sourceCampaign.id}`, config.botUsername).length, 1);
assert.deepEqual(inlineResults(db, 123456, `campaign:${sourceCampaign.id}`, config.botUsername), []);
const emojiEntity = { type: "custom_emoji" as const, offset: 0, length: 2, custom_emoji_id: "123" };
const originalMarkup = { inline_keyboard: [[{ text: "Visit", url: "https://example.com" }]] };
db.prepare("UPDATE campaigns SET message='⭐️ Offer', messageEntities=?, inlineOptions=? WHERE id=?")
  .run(JSON.stringify([emojiEntity]), JSON.stringify({ link_preview_options: { is_disabled: true }, reply_markup: originalMarkup }), sourceCampaign.id);
const textResult = inlineResults(db, 987654, `campaign:${sourceCampaign.id}`, config.botUsername)[0];
assert.equal(textResult?.type, "article");
if (textResult?.type === "article") {
  assert.deepEqual(textResult.input_message_content, { message_text: "⭐️ Offer", entities: [emojiEntity], link_preview_options: { is_disabled: true } });
  assert.deepEqual(textResult.reply_markup, originalMarkup);
}
db.prepare("UPDATE campaigns SET inlineOptions=? WHERE id=?").run(JSON.stringify({ reply_markup: originalMarkup }), sourceCampaign.id);
const richTextResult = inlineResults(db, 987654, `campaign:${sourceCampaign.id}`, config.botUsername)[0];
assert.equal(richTextResult?.type, "article");
if (richTextResult?.type === "article") {
  assert.deepEqual(richTextResult.reply_markup, originalMarkup);
  assert.match(JSON.stringify(richTextResult.input_message_content), new RegExp(`tg-emoji emoji-id=\\\\"${emojiEntity.custom_emoji_id}`));
  assert.match(JSON.stringify(richTextResult.input_message_content), /tg-button-row.*posted by IOAds/);
  assert.doesNotMatch(JSON.stringify(richTextResult.input_message_content), /6269269392949782410|📣/);
}
assert.equal(textWithEntitiesHtml("⭐️ <Offer>", [emojiEntity]), '<tg-emoji emoji-id="123">⭐️</tg-emoji> &lt;Offer&gt;');
db.prepare("UPDATE campaigns SET inlineMode = 1, nextRunAt = ? WHERE id = ?").run("2001-01-01T00:00:00.000Z", sourceCampaign.id);
await runSchedulerOnce(db, () => adapter);
assert.deepEqual(adapter.inlineSent.at(-1), { chatId: "-100123", query: `campaign:${sourceCampaign.id}` });
assert.equal(adapter.inlineSent.length, 1);
const animation = cachedInlineMedia({ animation: { file_id: "animation-id", mime_type: "video/mp4" }, document: { file_id: "document-id" }, caption: "A caption", show_caption_above_media: true } as Parameters<typeof cachedInlineMedia>[0]);
assert.deepEqual(animation, { type: "mpeg4_gif", mpeg4_file_id: "animation-id", caption: "A caption", caption_entities: undefined, show_caption_above_media: true });
db.prepare("UPDATE campaigns SET richMessage=?,richContent=NULL,contentKind='media' WHERE id=?")
  .run(JSON.stringify({ type: "photo", photo_file_id: "photo-id", caption: "⭐️ Offer", caption_entities: [emojiEntity] }), sourceCampaign.id);
const mediaResult = inlineResults(db, 987654, `campaign:${sourceCampaign.id}`, config.botUsername)[0];
assert.equal(mediaResult?.type, "article");
if (mediaResult?.type === "article" && "rich_message" in mediaResult.input_message_content) {
  assert.deepEqual(mediaResult.input_message_content.rich_message.blocks?.[0], { type: "photo", photo: { type: "photo", media: "photo-id" }, caption: { text: [{ type: "custom_emoji", custom_emoji_id: "123", alternative_text: "⭐️" }, " Offer"] } });
  assert.equal(mediaResult.input_message_content.rich_message.blocks?.at(-1)?.type, "buttons");
}
const rich = reusableRichMessage({ blocks: [
  { type: "heading", size: 2, text: { type: "bold", text: "Offer" } },
  { type: "paragraph", text: { type: "custom_emoji", custom_emoji_id: "123", alternative_text: "⭐" } },
  { type: "photo", photo: [{ file_id: "cached-photo", file_unique_id: "unique", width: 100, height: 100 }], has_spoiler: true },
] } as Parameters<typeof reusableRichMessage>[0]);
assert.throws(() => reusableRichMessage({ blocks: [{ type: "buttons", buttons: [{ text: "Action", callback_data: "other-bot" }] }] } as Parameters<typeof reusableRichMessage>[0]), /buttons tied to another bot/);
assert.deepEqual(rich.blocks?.[2], { type: "photo", photo: { type: "photo", media: "cached-photo" }, has_spoiler: true });
db.prepare("UPDATE campaigns SET richContent=?,contentKind='rich' WHERE id=?").run(JSON.stringify(rich), sourceCampaign.id);
const richResult = inlineResults(db, 987654, `campaign:${sourceCampaign.id}`, config.botUsername)[0];
assert.equal(richResult?.type, "article");
if (richResult?.type === "article" && "rich_message" in richResult.input_message_content) {
  assert.deepEqual(richResult.input_message_content.rich_message.blocks?.slice(0, -1), rich.blocks);
  assert.deepEqual(richResult.input_message_content.rich_message.blocks?.at(-1), { type: "buttons", align: "right", buttons: [{ text: "posted by IOAds", url: "https://t.me/ioads_test_bot?start=posted" }] });
}
config.botUsername = originalBotUsername;
const originalArchiveChat = config.archiveChat;
config.archiveChat = "-100206";
const selective = new FakeTelegramAdapter();
selective.canPost = async (chatId) => chatId !== "-100205";
setAdapterForTest("tenant-a", accountId, selective);
for (let index = 200; index < 208; index++) db.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,chatKind,createdAt,updatedAt) VALUES (?,?,?,?,'group',?,?)")
  .run("tenant-a", accountId, `-100${index}`, `Group ${index}`, new Date().toISOString(), new Date().toISOString());
assert.deepEqual(await selectAllTargets(db, "tenant-a", sourceCampaign.id), { selected: 7, skipped: 2 });
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE campaignId=? AND enabled=1").get(sourceCampaign.id) as { n: number }).n, 7);
const targetEnabled = (chatId: string) => (db.prepare("SELECT enabled FROM campaignTargets WHERE campaignId=? AND accountId=? AND chatId=?")
  .get(sourceCampaign.id, accountId, chatId) as { enabled: number } | undefined)?.enabled;
await assert.rejects(
  () => selectAllTargets(db, "tenant-a", sourceCampaign.id, accountId, ["-100205"], ["-100200"]),
  /no longer available/
);
assert.equal(targetEnabled("-100200"), 1);
await selectAllTargets(db, "tenant-a", sourceCampaign.id, accountId, [], ["-100200"]);
assert.equal(targetEnabled("-100200"), 0);
await selectAllTargets(db, "tenant-a", sourceCampaign.id, accountId, ["-100200"], []);
assert.equal(targetEnabled("-100200"), 1);
assert.equal(clearTargets(db, "tenant-a", sourceCampaign.id), 7);
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE campaignId=? AND enabled=1").get(sourceCampaign.id) as { n: number }).n, 0);
assert.deepEqual(await selectAllTargets(db, "tenant-a", sourceCampaign.id), { selected: 7, skipped: 2 });
assert.equal(clearTargets(db, "tenant-a", sourceCampaign.id), 7);
config.archiveChat = originalArchiveChat;
 db.prepare("INSERT INTO accounts (accountId, tenantId, ownerId, session, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)").run("second", "tenant-a", 42, "fake", new Date().toISOString(), new Date().toISOString());
 setAdapterForTest("tenant-a", "second", new FakeTelegramAdapter());
 await assert.rejects(() => loginStart(db, "tenant-a", "+10000000001", "second"));
 applyDesired(db, { ...desired, tierCode: "pro", version: 2 });
 for (const nextId of ["second", "third"]) {
    if (nextId === "third") db.prepare("INSERT INTO accounts (accountId, tenantId, ownerId, session, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)").run(nextId, "tenant-a", 42, "fake", new Date().toISOString(), new Date().toISOString());
   setAdapterForTest("tenant-a", nextId, new FakeTelegramAdapter());
  assert.equal((await loginStart(db, "tenant-a", nextId === "second" ? "+12345678912" : "+12345678913", nextId)).sent, true);
  db.prepare("UPDATE accounts SET status = 'active', session = 'fake' WHERE tenantId = ? AND accountId = ?").run("tenant-a", nextId);
}
 await assert.rejects(() => loginStart(db, "tenant-a", "+second", "second"), /already connected/);
const loginDb = openDb(":memory:");
applyDesired(loginDb, { ...desired, tenantId: "tenant-login" });
const loginAdapter = new FakeTelegramAdapter();
setAdapterForTest("tenant-login", "new-account", loginAdapter);
assert.equal((await loginStart(loginDb, "tenant-login", "+12345678901", "new-account")).sent, true);
assert.deepEqual(loginDb.prepare("SELECT status, phoneCodeHash FROM accounts WHERE accountId = ?").get("new-account"), { status: "connecting", phoneCodeHash: "fake-hash" });
await loginComplete(loginDb, "tenant-login", "new-account", "+12345678901", "12345");
assert.deepEqual(loginDb.prepare("SELECT status, phone, telegramUserId, phoneCodeHash FROM accounts WHERE accountId = ?").get("new-account"), { status: "active", phone: "+12345678901", telegramUserId: 1, phoneCodeHash: null });
loginAdapter.groups.push({ chatId: "-100101", title: "The group", username: null, kind: "group" }, { chatId: "-100102", title: "The channel", username: null, kind: "channel" });
loginDb.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,enabled,createdAt,updatedAt) VALUES ('tenant-login','new-account','-100102','Old channel',1,?,?)").run(now(), now());
assert.equal((await syncGroups(loginDb, "tenant-login", "new-account") as unknown[]).length, 1);
assert.deepEqual(loginDb.prepare("SELECT chatKind,enabled FROM groups WHERE chatId='-100102'").get(), { chatKind: "channel", enabled: 0 });
await assert.rejects(() => setGroup(loginDb, "tenant-login", "new-account", "-100102", true, undefined, 0), /group not found/);
applyDesired(loginDb, { ...desired, tenantId: "tenant-login", tierCode: "pro", version: 2 });
loginDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,phone,status,createdAt,updatedAt) VALUES ('reconnect-existing','tenant-login',42,'+12345678902','logged_out',?,?)").run(now(), now());
const reconnectAdapter = new FakeTelegramAdapter();
reconnectAdapter.signIn = async () => ({ session: "fake-session", userId: 2, displayName: "Second Account" });
setAdapterForTest("tenant-login", "reconnect-existing", reconnectAdapter);
assert.equal((await loginStart(loginDb, "tenant-login", "+12345678902", "reconnect-existing")).accountId, "reconnect-existing");
await loginComplete(loginDb, "tenant-login", "reconnect-existing", "+12345678902", "12345");
assert.deepEqual(loginDb.prepare("SELECT status,displayName FROM accounts WHERE accountId='reconnect-existing'").get(), { status: "active", displayName: "Second Account" });
const duplicateAdapter = new FakeTelegramAdapter();
setAdapterForTest("tenant-login", "duplicate-attempt", duplicateAdapter);
await loginStart(loginDb, "tenant-login", "+12345678903", "duplicate-attempt");
await assert.rejects(() => loginComplete(loginDb, "tenant-login", "duplicate-attempt", "+12345678903", "12345"), /already connected/);
assert.equal(loginDb.prepare("SELECT 1 FROM accounts WHERE accountId='duplicate-attempt'").get(), undefined);
const ownerAdapter = new FakeTelegramAdapter();
ownerAdapter.signIn = async () => ({ session: "owner-session", userId: 42, displayName: "Owner" });
setAdapterForTest("tenant-login", "owner-attempt", ownerAdapter);
await loginStart(loginDb, "tenant-login", "+12345678904", "owner-attempt");
await assert.rejects(() => loginComplete(loginDb, "tenant-login", "owner-attempt", "+12345678904", "12345"), /account operating this bot cannot be connected/);
assert.equal(loginDb.prepare("SELECT 1 FROM accounts WHERE accountId='owner-attempt'").get(), undefined);
const smsCode = { _: "authenticationCodeTypeSms", length: 5 } as const;
const phoneCode = {
  _: "authorizationStateWaitCode",
  code_info: { _: "authenticationCodeInfo", phone_number: "+12345678901", type: smsCode, timeout: 30 },
} as const;
assert.match(describeLoginCode(phoneCode).deliveryHint!, /SMS/);
const blockedCode = describeLoginCode({
  ...phoneCode, code_info: {
    ...phoneCode.code_info, next_type: smsCode,
    type: { _: "authenticationCodeTypeFirebaseIos", length: 5, receipt: "", push_timeout: 30 },
  },
}, 1000);
assert.equal(blockedCode.codeUnavailable, true);
assert.equal(blockedCode.resendAt, 31_000);
assert.match(blockedCode.deliveryHint!, /requires its official mobile app/);
assert.match(describeLoginCode({
  _: "authorizationStateWaitEmailCode",
  allow_apple_id: false, allow_google_id: false,
  code_info: { _: "emailAddressAuthenticationCodeInfo", email_address_pattern: "a***@example.com", length: 6 },
}).deliveryHint!, /a\*\*\*@example\.com/);
const unavailableAdapter = new FakeTelegramAdapter();
unavailableAdapter.sendCode = async () => ({ phoneCodeHash: "fake-hash", ...blockedCode });
setAdapterForTest("tenant-login", "unavailable-code-attempt", unavailableAdapter);
const unavailable = await loginStart(loginDb, "tenant-login", "+12345678903", "unavailable-code-attempt");
assert.equal(unavailable.sent, undefined);
assert.equal(unavailable.codeUnavailable, true);
await cancelLogin(loginDb, "tenant-login", "unavailable-code-attempt");

// QR login uses the existing account lifecycle and restricts access to its owner.
const qrAdapter = new FakeTelegramAdapter();
setAdapterForTest("tenant-login", "qr-attempt", qrAdapter);
const qr = await loginStart(loginDb, "tenant-login", "+12345678905", "qr-attempt", "qr");
assert.equal(qr.qr?.state, "scan");
assert.throws(() => qrLoginStatus(loginDb, "other-tenant", "qr-attempt"), /Login code was not requested/);
assert.throws(() => resendLoginCode(loginDb, "tenant-login", "qr-attempt"), /Login code was not requested/);
qrAdapter.qrStatus = async () => ({ state: "ready" });
qrAdapter.signIn = async (_phone, marker) => {
  assert.equal(marker, "tdlib:qr");
  throw new Error("QR_ACCOUNT_MISMATCH");
};
assert.equal((await qrLoginStatus(loginDb, "tenant-login", "qr-attempt")).state, "ready");
await assert.rejects(() => loginComplete(loginDb, "tenant-login", "qr-attempt", "+12345678905", ""), /QR_ACCOUNT_MISMATCH/);
assert.equal(loginDb.prepare("SELECT 1 FROM accounts WHERE accountId='qr-attempt'").get(), undefined);
qrAdapter.signIn = async () => ({ session: "qr-session", userId: 3, displayName: "QR sender" });
await loginStart(loginDb, "tenant-login", "+12345678905", "qr-attempt", "qr");
await loginComplete(loginDb, "tenant-login", "qr-attempt", "+12345678905", "");
assert.deepEqual(loginDb.prepare("SELECT status,phoneCodeHash FROM accounts WHERE accountId='qr-attempt'").get(), { status: "active", phoneCodeHash: null });
await deleteAccount(loginDb, "tenant-login", "qr-attempt");

const backup = new FakeTelegramAdapter();
backup.resendCode = async () => ({ deliveryHint: "Telegram selected a phone call." });
backup.signIn = async () => ({ session: "backup-session", userId: 3, displayName: "Backup sender" });
setAdapterForTest("tenant-login", "backup-attempt", backup);
const backupApi = { id: config.backupTelegramApiId, hash: config.backupTelegramApiHash };
config.backupTelegramApiId = config.telegramApiId + 1;
config.backupTelegramApiHash = "backup-test-hash";
assert.equal((await loginStart(loginDb, "tenant-login", "+12345678906", "backup-attempt", "phone", true)).backupClient, true);
assert.equal((await resendLoginCode(loginDb, "tenant-login", "backup-attempt")).deliveryHint, "Telegram selected a phone call.");
await loginComplete(loginDb, "tenant-login", "backup-attempt", "+12345678906", "12345");
assert.deepEqual(loginDb.prepare("SELECT status,useBackupClient FROM accounts WHERE accountId='backup-attempt'").get(), { status: "active", useBackupClient: 1 });
await deleteAccount(loginDb, "tenant-login", "backup-attempt");
config.backupTelegramApiId = backupApi.id;
config.backupTelegramApiHash = backupApi.hash;
const savedLogin = loginDb.prepare("SELECT session,status FROM accounts WHERE accountId='new-account'").get();
loginAdapter.logout = async () => { throw new Error("Telegram unavailable"); };
await assert.rejects(() => logout(loginDb, "tenant-login", "new-account"), /Telegram unavailable/);
assert.deepEqual(loginDb.prepare("SELECT session,status FROM accounts WHERE accountId='new-account'").get(), savedLogin);
loginAdapter.logout = async () => {};
loginDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,status,createdAt,updatedAt) VALUES ('failed-attempt','tenant-login',42,'logged_out',?,?)").run(now(), now());
await deleteAccount(loginDb, "tenant-login", "failed-attempt");
assert.equal(loginDb.prepare("SELECT 1 FROM accounts WHERE accountId='failed-attempt'").get(), undefined);
loginDb.close();
const policyDir = mkdtempSync(join(tmpdir(), "ioads-policy-"));
const policyPath = join(policyDir, "ads.sqlite");
const policyDb = openDb(policyPath);
applyDesired(policyDb, { ...desired, tenantId: "ads:42", tierCode: "free" });
policyDb.prepare("INSERT INTO localUsers (telegramId,tenantId,tierCode,forceJoined,createdAt,updatedAt) VALUES (42,'ads:42','free',1,?,?)").run(now(), now());
policyDb.prepare("UPDATE tenants SET limits=? WHERE tenantId='ads:42'").run(JSON.stringify({ ...tierLimits("free"), dailyMessages: 500 }));
policyDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt) VALUES ('owner-saved','ads:42',42,42,'fake','active',?,?)").run(now(), now());
policyDb.close();
const migratedPolicy = openDb(policyPath);
assert.equal((JSON.parse((migratedPolicy.prepare("SELECT limits FROM tenants WHERE tenantId='ads:42'").get() as { limits: string }).limits) as { dailyMessages: number }).dailyMessages, 2000);
assert.deepEqual(migratedPolicy.prepare("SELECT status,session FROM accounts WHERE accountId='owner-saved'").get(), { status: "logged_out", session: null });
migratedPolicy.close();
rmSync(policyDir, { recursive: true, force: true });
const restartDir = mkdtempSync(join(tmpdir(), "ioads-restart-"));
const restartPath = join(restartDir, "ads.sqlite");
const restartDb = openDb(restartPath);
applyDesired(restartDb, { ...desired, tenantId: "tenant-restart", tierCode: "pro" });
const encryptedSession = seal("tdlib:preserved", config.sessionEncryptionKey);
restartDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,session,sessionType,status,createdAt,updatedAt) VALUES ('preserved','tenant-restart',42,?,'tdlib','active',?,?)").run(encryptedSession, now(), now());
restartDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,session,sessionType,status,createdAt,updatedAt) VALUES ('legacy','tenant-restart',42,'old-string','gramjs','active',?,?)").run(now(), now());
restartDb.close();
const reopened = openDb(restartPath);
assert.deepEqual(reopened.prepare("SELECT status,session FROM accounts WHERE accountId='preserved'").get(), { status: "active", session: encryptedSession });
assert.deepEqual(reopened.prepare("SELECT status,session FROM accounts WHERE accountId='legacy'").get(), { status: "logged_out", session: null });
reopened.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,session,sessionType,status,createdAt,updatedAt) VALUES ('second-live','tenant-restart',42,?,'tdlib','active',?,?)").run(seal("tdlib:second-live", config.sessionEncryptionKey), now(), now());
applyDesired(reopened, { ...desired, tenantId: "tenant-restart", tierCode: "starter", version: 2 });
assert.equal((reopened.prepare("SELECT status FROM accounts WHERE accountId='second-live'").get() as { status: string }).status, "limit_paused");
assert.ok((reopened.prepare("SELECT session FROM accounts WHERE accountId='second-live'").get() as { session: string }).session);
applyDesired(reopened, { ...desired, tenantId: "tenant-restart", tierCode: "pro", version: 3 });
assert.equal((reopened.prepare("SELECT status FROM accounts WHERE accountId='second-live'").get() as { status: string }).status, "active");
reopened.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,phone,status,createdAt,updatedAt) VALUES ('recoverable','tenant-restart',42,'+12345678901','logged_out',?,?)").run(now(), now());
const originalDataDir = config.dataDir;
config.dataDir = restartDir;
const savedTdlibDir = join(restartDir, "tdlib", createHash("sha256").update("recoverable").digest("hex"));
mkdirSync(savedTdlibDir, { recursive: true });
writeFileSync(join(savedTdlibDir, "td.binlog"), "saved session fixture");
setAdapterForTest("tenant-restart", "recoverable", new FakeTelegramAdapter());
assert.equal(canRestoreAccount(reopened, "tenant-restart", "recoverable"), true);
assert.equal(await restoreAccount(reopened, "tenant-restart", "recoverable"), true);
assert.equal((reopened.prepare("SELECT status FROM accounts WHERE accountId='recoverable'").get() as { status: string }).status, "active");
reopened.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,phone,status,createdAt,updatedAt) VALUES ('owner-restore','tenant-restart',42,'+12345678909','logged_out',?,?)").run(now(), now());
const ownerTdlibDir = join(restartDir, "tdlib", createHash("sha256").update("owner-restore").digest("hex"));
mkdirSync(ownerTdlibDir, { recursive: true });
writeFileSync(join(ownerTdlibDir, "td.binlog"), "saved owner session fixture");
const ownerRestoreAdapter = new FakeTelegramAdapter();
ownerRestoreAdapter.resumeSession = async () => ({ userId: 42, displayName: "Owner" });
setAdapterForTest("tenant-restart", "owner-restore", ownerRestoreAdapter);
assert.equal(canRestoreAccount(reopened, "tenant-restart", "owner-restore"), true);
await assert.rejects(() => restoreAccount(reopened, "tenant-restart", "owner-restore"), /account operating this bot cannot be connected/);
assert.equal((reopened.prepare("SELECT status FROM accounts WHERE accountId='owner-restore'").get() as { status: string }).status, "logged_out");
config.dataDir = originalDataDir;
reopened.close();
rmSync(restartDir, { recursive: true, force: true });
const migrationDir = mkdtempSync(join(tmpdir(), "ioads-target-migration-"));
const migrationPath = join(migrationDir, "ads.sqlite");
const oldTargetsDb = openDb(migrationPath);
applyDesired(oldTargetsDb, { ...desired, tenantId: "tenant-migration", tierCode: "pro" });
for (const id of ["one", "two"]) {
  oldTargetsDb.prepare("INSERT INTO accounts (accountId,tenantId,ownerId,telegramUserId,session,status,createdAt,updatedAt) VALUES (?,'tenant-migration',42,?,'fake','active',?,?)").run(id, id === "one" ? 101 : 102, now(), now());
  oldTargetsDb.prepare("INSERT INTO groups (tenantId,accountId,chatId,title,chatKind,enabled,createdAt,updatedAt) VALUES ('tenant-migration',?,'-1001','Shared','group',1,?,?)").run(id, now(), now());
}
const migrationCampaign = createCampaign(oldTargetsDb, "tenant-migration", { name: "Preserved", message: "hello", senderAccountId: "one" }) as { id: number };
oldTargetsDb.exec(`DROP TABLE campaignTargets; CREATE TABLE campaignTargets (campaignId INTEGER NOT NULL, tenantId TEXT NOT NULL, accountId TEXT NOT NULL, chatId TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, PRIMARY KEY (campaignId, chatId), FOREIGN KEY (campaignId) REFERENCES campaigns(id) ON DELETE CASCADE, FOREIGN KEY (tenantId, accountId, chatId) REFERENCES groups(tenantId, accountId, chatId) ON DELETE CASCADE)`);
oldTargetsDb.prepare("INSERT INTO campaignTargets (campaignId,tenantId,accountId,chatId,createdAt,updatedAt) VALUES (?,'tenant-migration','one','-1001',?,?)").run(migrationCampaign.id, now(), now());
oldTargetsDb.close();
const migratedTargetsDb = openDb(migrationPath);
assert.equal((migratedTargetsDb.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE campaignId=?").get(migrationCampaign.id) as { n: number }).n, 1);
await addTarget(migratedTargetsDb, "tenant-migration", migrationCampaign.id, "-1001", "two");
assert.equal((migratedTargetsDb.prepare("SELECT COUNT(*) AS n FROM campaignTargets WHERE campaignId=?").get(migrationCampaign.id) as { n: number }).n, 2);
migratedTargetsDb.close();
rmSync(migrationDir, { recursive: true, force: true });
assert.throws(() => createCampaign(db, "tenant-a", { name: "Foreign", message: "message", senderAccountId: "missing", intervalSeconds: 60 }));
db.prepare("INSERT INTO accounts (accountId, tenantId, ownerId, status, createdAt, updatedAt) VALUES (?, ?, ?, 'connecting', ?, ?)").run("login-pending", "tenant-a", 42, new Date().toISOString(), new Date().toISOString());
setAdapterForTest("tenant-a", "login-pending", new FakeTelegramAdapter());
await cancelLogin(db, "tenant-a", "login-pending");
assert.equal(db.prepare("SELECT 1 FROM accounts WHERE accountId = ?").get("login-pending"), undefined);
const initData = (token: string, userId: number): string => {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: userId }) });
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, value]) => `${key}=${value}`).join("\n");
  params.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update(token).digest()).update(check).digest("hex"));
  return params.toString();
};
const controlToken = "123456:control-token";
storeControlBotToken(db, "tenant-a", controlToken, "test-fingerprint");
await setGroup(db, "tenant-a", accountId, "-100123", true, "custom", tierRank("pro"));
const apiServer = express().use("/api", createApiRouter(db)).listen(0);
const apiPort = (apiServer.address() as AddressInfo).port;
const ownerHeaders = { "X-Telegram-Init-Data": initData(controlToken, 42), "content-type": "application/json" };
const override = await fetch(`http://127.0.0.1:${apiPort}/api/tenants/tenant-a/groups/${accountId}/-100123/override`, { method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ messageOverride: "pro copy" }) });
assert.equal(override.status, 204);
assert.equal((db.prepare("SELECT messageOverride FROM groups WHERE tenantId = ? AND chatId = ?").get("tenant-a", "-100123") as { messageOverride: string }).messageOverride, "pro copy");
applyDesired(db, { ...desired, version: 3 });
db.prepare("DELETE FROM campaigns WHERE id = ?").run((campaign as { id: number }).id);
const downgraded = createCampaign(db, "tenant-a", { name: "Downgraded", message: "default after downgrade", senderAccountId: accountId, intervalSeconds: 300 });
await addTarget(db, "tenant-a", Number((downgraded as { id: number }).id), "-100123");
setCampaignStatus(db, "tenant-a", Number((downgraded as { id: number }).id), "scheduled");
await runSchedulerOnce(db, () => adapter);
assert.equal(adapter.sent.at(-1)?.message, "default after downgrade");
const editedId = Number((downgraded as { id: number }).id);
const beforeEdit = db.prepare("SELECT status,intervalSeconds,nextRunAt FROM campaigns WHERE id=?").get(editedId);
const beforeTargets = db.prepare("SELECT accountId,chatId,enabled FROM campaignTargets WHERE campaignId=?").all(editedId);
const updatedEntities = JSON.stringify([{ type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "123" }]);
const updatedMarkup = JSON.stringify({ reply_markup: { inline_keyboard: [[{ text: "More", url: "https://example.com" }]] } });
assert.equal(saveCampaignPost(db, "tenant-a", {
  name: "⭐️ Edited", message: "⭐️ Edited post", messageEntities: updatedEntities,
  sourceChatId: "-100archive", sourceMessageId: 17, richMessage: null, richContent: null,
  inlineOptions: updatedMarkup, contentKind: "text", inlineMode: 1,
}, accountId, editedId), editedId);
assert.deepEqual(db.prepare("SELECT status,intervalSeconds,nextRunAt FROM campaigns WHERE id=?").get(editedId), beforeEdit);
assert.deepEqual(db.prepare("SELECT accountId,chatId,enabled FROM campaignTargets WHERE campaignId=?").all(editedId), beforeTargets);
assert.deepEqual(db.prepare("SELECT name,message,messageEntities,sourceChatId,sourceMessageId,richMessage,richContent,inlineOptions,contentKind,inlineMode FROM campaigns WHERE id=?").get(editedId), {
  name: "⭐️ Edited", message: "⭐️ Edited post", messageEntities: updatedEntities, sourceChatId: "-100archive",
  sourceMessageId: 17, richMessage: null, richContent: null, inlineOptions: updatedMarkup, contentKind: "text", inlineMode: 1,
});
assert.throws(() => saveCampaignPost(db, "wrong-tenant", {
  name: "Bad", message: "Bad", messageEntities: "[]", sourceChatId: null, sourceMessageId: null,
  richMessage: null, richContent: null, inlineOptions: "{}", contentKind: "text", inlineMode: 0,
}, accountId, editedId), /campaign not found/);
  assert.throws(() => createCampaign(db, "tenant-a", { name: "Third", message: "message", senderAccountId: accountId, intervalSeconds: 300 }));
assert.equal(bearerToken("Bearer rental-secret"), "rental-secret");
assert.equal(secretMatches("rental-secret", "rental-secret"), true);
const app = express();
app.use("/api/tenants/:tenantId", ownerAuth(db), (_req, res) => res.json({ ok: true }));
const server = app.listen(0);
const port = (server.address() as AddressInfo).port;
const response = await fetch(`http://127.0.0.1:${port}/api/tenants/tenant-a`, { headers: { "X-Telegram-Init-Data": initData(controlToken, 42) } });
assert.equal(response.status, 200);
db.prepare("UPDATE tenants SET controlBotToken = NULL WHERE tenantId = ?").run("tenant-a");
const unprovisioned = await fetch(`http://127.0.0.1:${port}/api/tenants/tenant-a`, { headers: { "X-Telegram-Init-Data": initData(controlToken, 42) } });
assert.equal(unprovisioned.status, 503);
storeControlBotToken(db, "tenant-a", controlToken, "test-fingerprint");
const crossTenant = await fetch(`http://127.0.0.1:${port}/api/tenants/tenant-a`, { headers: { "X-Telegram-Init-Data": initData(controlToken, 43) } });
assert.equal(crossTenant.status, 403);
const invalidInitData = await fetch(`http://127.0.0.1:${port}/api/tenants/tenant-a`, { headers: { "X-Telegram-Init-Data": "auth_date=1" } });
assert.equal(invalidInitData.status, 401);
const storedToken = (db.prepare("SELECT controlBotToken FROM tenants WHERE tenantId = ?").get("tenant-a") as { controlBotToken: string }).controlBotToken;
assert.notEqual(storedToken, controlToken);
assert.match(storedToken, /^[^.]+\.[^.]+\.[^.]+$/);
const starterOverride = await fetch(`http://127.0.0.1:${apiPort}/api/tenants/tenant-a/groups/${accountId}/-100123/override`, { method: "PATCH", headers: ownerHeaders, body: JSON.stringify({ messageOverride: "blocked copy" }) });
assert.equal(starterOverride.status, 400);
const previousToken = config.botToken;
config.botToken = "123456:standalone-fixture";
const standaloneId = "ads:993";
const fixtureTime = now();
db.prepare("INSERT INTO tenants (tenantId,productId,ownerId,state,tierCode,runtime,version,trial,limits,config,updatedAt,appliedAt) VALUES (?,'ads-standalone',993,'active','free','service',1,0,?,'{}',?,?)")
  .run(standaloneId, JSON.stringify(tierLimits("free")), fixtureTime, fixtureTime);
db.prepare("INSERT INTO localUsers (telegramId,tenantId,forceJoined,createdAt,updatedAt) VALUES (993,?,1,?,?)").run(standaloneId, fixtureTime, fixtureTime);
const signedWorkspace = (userId: number) => ({ "X-Telegram-Init-Data": initData(config.botToken, userId) });
const workspaceUrl = `http://127.0.0.1:${apiPort}/api/workspace`;
const overviewUrl = `http://127.0.0.1:${apiPort}/api/tenants/${encodeURIComponent(standaloneId)}/overview`;
assert.deepEqual(await (await fetch(workspaceUrl, { headers: signedWorkspace(993) })).json(), { data: { tenantId: standaloneId } });
assert.equal((await fetch(overviewUrl, { headers: signedWorkspace(993) })).status, 200);
assert.equal((await fetch(overviewUrl, { headers: signedWorkspace(42) })).status, 401);
assert.equal((await fetch(overviewUrl, { headers: { "X-Telegram-Init-Data": initData(controlToken, 993) } })).status, 401);
db.prepare("UPDATE localUsers SET forceJoined=0 WHERE telegramId=993").run();
assert.equal((await fetch(overviewUrl, { headers: signedWorkspace(993) })).status, 403);
db.prepare("UPDATE localUsers SET forceJoined=1,blocked=1 WHERE telegramId=993").run();
assert.equal((await fetch(workspaceUrl, { headers: signedWorkspace(993) })).status, 403);
config.botToken = previousToken;
apiServer.close();
server.close();
assert.equal(applyDesired(db, { ...desired, version: 4, state: "purged" }), "apply");
assert.equal(getTenant(db, "tenant-a"), undefined);
assert.equal(db.prepare("SELECT 1 FROM accounts WHERE tenantId = ?").get("tenant-a"), undefined);
assert.equal(applyDesired(db, { ...desired, version: 3 }), "stale");
assert.equal(bearerToken("Bearer old"), "old");
console.log("ads: versioning, rank gate, ownership, and contract boundary pass");
