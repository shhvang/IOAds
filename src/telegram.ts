import { createClient, configure, type Client } from "tdl";
import { getTdjson } from "prebuilt-tdlib";
import type * as Td from "tdlib-types";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Api } from "grammy";
import { backupClientAvailable, config } from "./config.js";

configure({ tdjson: getTdjson() });

export interface TelegramDialog {
  chatId: string;
  title: string;
  username: string | null;
  inviteLink?: string | null;
  kind: "group" | "channel";
}

export type CodeDelivery = { deliveryHint?: string; resendAt?: number; codeUnavailable?: true };
export type QrLogin = { state: "scan"; link: string } | { state: "password" | "ready" };

export interface TelegramAdapter {
  sendCode(phone: string): Promise<{ phoneCodeHash: string } & CodeDelivery>;
  resendCode(): Promise<CodeDelivery>;
  startQr(): Promise<QrLogin>;
  qrStatus(): Promise<QrLogin>;
  signIn(phone: string, phoneCodeHash: string, code: string, password?: string): Promise<{ session: string; userId: number; displayName: string; username?: string | null }>;
  resumeSession(): Promise<{ userId: number; displayName: string; username?: string | null } | null>;
  profile(): Promise<{ userId: number; displayName: string; username?: string | null }>;
  dialogs(): Promise<TelegramDialog[]>;
  canPost(chatId: string): Promise<boolean>;
  sendMessage(chatId: string, message: string, entities?: Array<Record<string, unknown>>): Promise<void>;
  copyMessage(chatId: string, sourceChatId: string, messageId: number, requiresPremium?: boolean): Promise<void>;
  forwardMessage(chatId: string, sourceChatId: string, messageId: number): Promise<void>;
  sendInline(chatId: string, query: string): Promise<void>;
  logout(): Promise<void>;
  close(): Promise<void>;
}

type AuthPhase = "phone" | "password" | "qr" | "ready" | "closed";
type TdChat = Td.chat;

function loginDeliveryHint(type: Td.AuthenticationCodeType): string | undefined {
  switch (type._) {
    case "authenticationCodeTypeTelegramMessage": return "Switch to the Telegram account you’re connecting and check its verified Telegram service chat for the code.";
    case "authenticationCodeTypeSms":
    case "authenticationCodeTypeSmsWord":
    case "authenticationCodeTypeSmsPhrase": return "Telegram selected SMS for this login. Check the messages on the sender’s phone.";
    case "authenticationCodeTypeFirebaseAndroid":
    case "authenticationCodeTypeFirebaseIos": return undefined;
    case "authenticationCodeTypeCall": return "Telegram selected a phone call. Enter the code read out during the call.";
    case "authenticationCodeTypeFlashCall": return "Telegram selected a flash call. Enter the number shown for the incoming call.";
    case "authenticationCodeTypeMissedCall": return `Telegram selected a missed call. Enter the last ${type.length} digits of the caller’s number.`;
    case "authenticationCodeTypeFragment": return "Telegram selected Fragment for this login. Check the login code on Fragment.";
  }
}

export function describeLoginCode(state: Td.AuthorizationState, now = Date.now()): CodeDelivery {
  if (state._ === "authorizationStateWaitEmailAddress") throw new Error("EMAIL_LOGIN_REQUIRED");
  if (state._ === "authorizationStateWaitPremiumPurchase") throw new Error("PHONE_CODE_OFFICIAL_APP_REQUIRED");
  if (state._ === "authorizationStateWaitRegistration") throw new Error("TELEGRAM_REGISTRATION_REQUIRED");
  if (state._ === "authorizationStateWaitEmailCode") {
    const address = state.code_info.email_address_pattern;
    return { deliveryHint: `Check ${address && address !== "<unknown>" ? address : "your Telegram login email"} for the code.` };
  }
  if (state._ !== "authorizationStateWaitCode") throw new Error("Telegram did not return a login code prompt.");
  const { type, next_type: next, timeout } = state.code_info;
  const resendAt = next ? now + Math.max(0, timeout) * 1000 : undefined;
  const deliveryHint = loginDeliveryHint(type);
  if (deliveryHint) return {
    deliveryHint: type._ === "authenticationCodeTypeTelegramMessage" && !next
      ? `${deliveryHint} Telegram did not offer SMS or another way to receive this code.`
      : deliveryHint,
    resendAt,
  };
  return {
    codeUnavailable: true,
    deliveryHint: "Telegram selected an SMS method that requires its official mobile app. IOAds can’t send a code through that method.",
    resendAt,
  };
}

const sessionDirectory = (accountId: string): string => join(config.dataDir, "tdlib", createHash("sha256").update(accountId).digest("hex"));
export const hasTdlibSession = (accountId: string): boolean => existsSync(sessionDirectory(accountId)) && readdirSync(sessionDirectory(accountId)).some((file) => file !== "files");
export const removeTdlibSession = (accountId: string): void => rmSync(sessionDirectory(accountId), { recursive: true, force: true });

function chatId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw new Error("invalid chat id");
  return id;
}

async function archiveMessage(current: Client, sourceChat: string, messageId: number) {
  const sourceId = sourceChat.startsWith("@")
    ? (await current.invoke({ _: "searchPublicChat", username: sourceChat.slice(1) })).id
    : chatId(sourceChat);
  const tdMessageId = messageId * 1_048_576;
  if (!Number.isSafeInteger(tdMessageId) || tdMessageId <= 0) throw new Error("invalid archive message id");
  return { sourceId, tdMessageId };
}

async function readArchivedForward(current: Client, sourceChat: string, sourceId: number, messageId: number, senderId: number) {
  const read = () => current.invoke({ _: "getMessage", chat_id: sourceId, message_id: messageId });
  try {
    return await read();
  } catch (error) {
    if (!/\b(?:chat|message) (?:is )?not found\b|CHANNEL_PRIVATE/i.test(String(error))) throw error;
    if (!config.botToken || !config.archiveChat || sourceChat !== config.archiveChat) {
      throw new Error("Sender cannot read the archived forward. Check archive access or reimport the post.", { cause: error });
    }
    const api = new Api(config.botToken, { apiRoot: config.telegramApiRoot, timeoutSeconds: 8 });
    const member = await api.getChatMember(sourceId, senderId);
    if (member.status !== "left") {
      throw new Error(member.status === "kicked"
        ? "Telegram has banned this sender from the archive channel."
        : "The archived forward is unavailable to this sender. Check archive history or reimport the post.", { cause: error });
    }
    const invite = await api.createChatInviteLink(sourceId, { member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 60 });
    try {
      const joined = await current.invoke({ _: "joinChatByInviteLink", invite_link: invite.invite_link });
      if (joined._ !== "chatJoinResultSuccess") throw new Error("Telegram requires approval for this sender to join the archive.");
      if (joined.chat_id !== sourceId) throw new Error("Telegram returned an unexpected archive chat.");
    } finally {
      await api.revokeChatInviteLink(sourceId, invite.invite_link).catch(() => {
        console.warn("Could not revoke the short-lived campaign archive invitation.");
      });
    }
    return read();
  }
}

function tdEntities(entities: Array<Record<string, unknown>>): Td.textEntity[] {
  const simple: Record<string, Td.TextEntityType> = {
    mention: { _: "textEntityTypeMention" }, hashtag: { _: "textEntityTypeHashtag" }, cashtag: { _: "textEntityTypeCashtag" },
    bot_command: { _: "textEntityTypeBotCommand" }, url: { _: "textEntityTypeUrl" }, email: { _: "textEntityTypeEmailAddress" },
    phone_number: { _: "textEntityTypePhoneNumber" }, bold: { _: "textEntityTypeBold" }, italic: { _: "textEntityTypeItalic" },
    underline: { _: "textEntityTypeUnderline" }, strikethrough: { _: "textEntityTypeStrikethrough" }, spoiler: { _: "textEntityTypeSpoiler" },
    code: { _: "textEntityTypeCode" }, pre: { _: "textEntityTypePre" }, blockquote: { _: "textEntityTypeBlockQuote" },
    expandable_blockquote: { _: "textEntityTypeExpandableBlockQuote" },
  };
  const result: Td.textEntity[] = [];
  for (const entity of entities) {
    const offset = Number(entity.offset), length = Number(entity.length);
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0) continue;
    let type = simple[String(entity.type)];
    if (entity.type === "text_link" && typeof entity.url === "string") type = { _: "textEntityTypeTextUrl", url: entity.url };
    if (entity.type === "text_mention" && entity.user && typeof entity.user === "object" && Number.isSafeInteger((entity.user as { id?: number }).id)) type = { _: "textEntityTypeMentionName", user_id: (entity.user as { id: number }).id };
    if (entity.type === "custom_emoji" && entity.custom_emoji_id) type = { _: "textEntityTypeCustomEmoji", custom_emoji_id: String(entity.custom_emoji_id) };
    if (entity.type === "pre" && typeof entity.language === "string") type = { _: "textEntityTypePreCode", language: entity.language };
    if (type) result.push({ _: "textEntity", offset, length, type });
  }
  return result;
}

export function withStandardEmoji(text: Td.formattedText): Td.formattedText {
  return { ...text, entities: text.entities.filter((entity) => entity.type._ !== "textEntityTypeCustomEmoji") };
}

export function standardEmojiCopy(content: Td.MessageContent, sourceId: number, messageId: number): Td.InputMessageContent$Input | undefined {
  if (content._ === "messageText") {
    return { _: "inputMessageText", text: withStandardEmoji(content.text), link_preview_options: content.link_preview_options };
  }
  if ("caption" in content) {
    return { _: "inputMessageForwarded", from_chat_id: sourceId, message_id: messageId, copy_options: {
      _: "messageCopyOptions", send_copy: true, replace_caption: true,
      new_caption: withStandardEmoji(content.caption),
      new_show_caption_above_media: "show_caption_above_media" in content && content.show_caption_above_media,
    } };
  }
}


export function createTelegramAdapter(accountId: string, useBackupClient = false): TelegramAdapter {
  if (useBackupClient && !backupClientAvailable()) throw new Error("The backup Telegram client is unavailable.");
  if (!config.telegramApiId || !config.telegramApiHash) throw new Error("TELEGRAM_API_ID and TELEGRAM_API_HASH are required");
  if (!config.sessionEncryptionKey) throw new Error("SESSION_ENCRYPTION_KEY is required before login");
  const directory = sessionDirectory(accountId);
  mkdirSync(directory, { recursive: true });
  let client: Client | null = null;
  let userId = 0;
  let displayName = "";
  let username: string | null = null;
  let userPremium = false;
  let authError: Error | null = null;
  let authPhase: AuthPhase = "phone";
  let firstAuthResolve!: () => void;
  const firstAuth = new Promise<void>((resolve) => { firstAuthResolve = resolve; });
  const phaseWaiters: Array<{ phases: AuthPhase[]; resolve(): void }> = [];
  let authReadyResolve!: () => void;
  let authReadyReject!: (error: Error) => void;
  const authReady = new Promise<void>((resolve, reject) => { authReadyResolve = resolve; authReadyReject = reject; });
  void authReady.catch(() => undefined);
  const sendWaiters = new Map<number, { resolve(): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  const sendResults = new Map<number, { error: Error | null; at: number }>();
  const sendError = (error: Td.error, state: Td.MessageSendingState | undefined): Error => {
    const wait = state?._ === "messageSendingStateFailed" && state.retry_after > 0 ? `; retry after ${state.retry_after}` : "";
    return new Error(`Telegram ${error.code}: ${error.message}${wait}`);
  };
  const finishSend = (temporaryId: number, error: Error | null): void => {
    const waiter = sendWaiters.get(temporaryId);
    if (waiter) {
      clearTimeout(waiter.timer);
      sendWaiters.delete(temporaryId);
      if (error) waiter.reject(error); else waiter.resolve();
    } else sendResults.set(temporaryId, { error, at: Date.now() });
    if (sendResults.size > 1000) for (const [id, result] of sendResults) if (Date.now() - result.at > 60_000) sendResults.delete(id);
  };
  const confirmed = async (message: Td.message): Promise<void> => {
    if (message.sending_state?._ === "messageSendingStateFailed") throw sendError(message.sending_state.error, message.sending_state);
    if (message.sending_state?._ !== "messageSendingStatePending") return;
    const result = sendResults.get(message.id);
    if (result) {
      sendResults.delete(message.id);
      if (result.error) throw result.error;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sendWaiters.delete(message.id);
        reject(new Error("sender confirmation timeout"));
      }, 65_000);
      sendWaiters.set(message.id, { resolve, reject, timer });
    });
  };
  let resending = false;
  const getCodeDelivery = (state: Td.AuthorizationState, request: "request" | "resend"): CodeDelivery => {
    const delivery = state._ === "authorizationStateWaitCode" ? state.code_info.type._ : "none";
    const next = state._ === "authorizationStateWaitCode" ? state.code_info.next_type?._ ?? "none" : "none";
    console.info(`ads login code ${request}: client=${useBackupClient ? "backup" : "primary"} state=${state._} delivery=${delivery} next=${next}`);
    return describeLoginCode(state);
  };
  const waitForPhase = async (...phases: AuthPhase[]): Promise<void> => {
    if (phases.includes(authPhase)) return;
    await new Promise<void>((resolve) => phaseWaiters.push({ phases, resolve }));
  };
  const setPhase = (phase: typeof authPhase): void => {
    authPhase = phase;
    for (let i = phaseWaiters.length - 1; i >= 0; i -= 1) if (phaseWaiters[i]!.phases.includes(phase)) phaseWaiters.splice(i, 1)[0]!.resolve();
  };
  const currentPhase = (): typeof authPhase => authPhase;
  const td = createClient({
    apiId: useBackupClient ? config.backupTelegramApiId : config.telegramApiId,
    apiHash: useBackupClient ? config.backupTelegramApiHash : config.telegramApiHash,
    databaseDirectory: directory,
    filesDirectory: join(directory, "files"),
    databaseEncryptionKey: config.sessionEncryptionKey,
  });
  client = td;
  td.on("error", (error) => { authError = error; authReadyReject(error); });
  td.on("update", (update) => {
    if (update._ === "updateUser" && update.user.id === userId) userPremium = update.user.is_premium;
    if (update._ === "updateMessageSendSucceeded") finishSend(update.old_message_id, null);
    if (update._ === "updateMessageSendFailed") finishSend(update.old_message_id, sendError(update.error, update.message.sending_state));
    if (update._ === "updateAuthorizationState") {
      const state = update.authorization_state;
      if (state._ !== "authorizationStateWaitTdlibParameters") firstAuthResolve();
      if (state._ === "authorizationStateWaitPhoneNumber") setPhase("phone");
      if (state._ === "authorizationStateWaitOtherDeviceConfirmation") setPhase("qr");
      if (state._ === "authorizationStateWaitPassword") setPhase("password");
      if (state._ === "authorizationStateClosed") {
        setPhase("closed");
        authReadyReject(new Error("Telegram closed the login session"));
      }
      if (state._ === "authorizationStateReady") {
        setPhase("ready");
        void td.invoke({ _: "getMe" }).then((me) => { userId = me.id; displayName = [me.first_name, me.last_name].filter(Boolean).join(" ").trim(); username = me.usernames?.active_usernames[0] ?? null; userPremium = me.is_premium; authReadyResolve(); }).catch(authReadyReject);
      }
    }
  });
  const waitForSession = async (promise: Promise<void>): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([promise, new Promise<void>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Telegram session check timed out")), 15_000);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  };
  const ready = async (): Promise<Client> => {
    await waitForSession(firstAuth);
    if (authPhase !== "ready") throw new Error("Telegram session is not authorized. Reconnect this sender account.");
    await waitForSession(authReady);
    if (authPhase !== "ready") throw new Error("Telegram session is not authorized. Reconnect this sender account.");
    return td;
  };
  const qrStatus = async (): Promise<QrLogin> => {
    await waitForSession(firstAuth);
    const state = await td.invoke({ _: "getAuthorizationState" });
    switch (state._) {
      case "authorizationStateWaitOtherDeviceConfirmation": return { state: "scan", link: state.link };
      case "authorizationStateWaitPassword": return { state: "password" };
      case "authorizationStateReady": return { state: "ready" };
      default: throw new Error("QR login expired. Cancel and start again.");
    }
  };
  return {
    async resumeSession() {
      await waitForSession(firstAuth);
      if (authPhase !== "ready") return null;
      await ready();
      return { userId, displayName, username };
    },
    async profile() {
      const current = await ready();
      const me = await current.invoke({ _: "getMe" });
      userId = me.id;
      displayName = [me.first_name, me.last_name].filter(Boolean).join(" ").trim();
      username = me.usernames?.active_usernames[0] ?? null;
      userPremium = me.is_premium;
      return { userId, displayName, username };
    },
    async sendCode(phone) {
      await waitForSession(firstAuth);
      if (authError) throw authError;
      const initial = await td.invoke({ _: "getAuthorizationState" });
      if (initial._ === "authorizationStateReady") throw new Error("This account is already connected");
      if (initial._ !== "authorizationStateWaitPhoneNumber") throw new Error("Telegram is not ready for a phone number");
      await td.invoke({
        _: "setAuthenticationPhoneNumber", phone_number: phone,
        settings: { _: "phoneNumberAuthenticationSettings", allow_missed_call: true },
      });
      const state = await td.invoke({ _: "getAuthorizationState" });
      if (state._ === "authorizationStateWaitCode" && state.code_info.phone_number.replace(/^\+/, "") !== phone.replace(/^\+/, ""))
        throw new Error("Telegram is waiting for a code for a different phone number");
      return { phoneCodeHash: "tdlib", ...getCodeDelivery(state, "request") };
    },
    async resendCode() {
      if (resending) throw new Error("A code request is already in progress.");
      resending = true;
      try {
        await waitForSession(firstAuth);
        const current = await td.invoke({ _: "getAuthorizationState" });
        if (current._ !== "authorizationStateWaitCode" || !current.code_info.next_type)
          throw new Error("Telegram did not offer another delivery method for this request.");
        if (current.code_info.timeout > 0) throw new Error(`Try again in ${current.code_info.timeout} seconds.`);
        await td.invoke({ _: "resendAuthenticationCode", reason: { _: "resendCodeReasonUserRequest" } });
        return getCodeDelivery(await td.invoke({ _: "getAuthorizationState" }), "resend");
      } finally { resending = false; }
    },
    async startQr() {
      await waitForSession(firstAuth);
      if (currentPhase() !== "phone") throw new Error("Cancel this login and start a new QR login.");
      await td.invoke({ _: "requestQrCodeAuthentication", other_user_ids: [] });
      await waitForSession(waitForPhase("qr", "password", "ready", "closed"));
      return qrStatus();
    },
    qrStatus,
    async signIn(phone, hash, code, password) {
      await waitForSession(firstAuth);
      let state = await td.invoke({ _: "getAuthorizationState" });
      if (state._ === "authorizationStateWaitCode" && hash !== "tdlib:qr") {
        if (state.code_info.phone_number.replace(/^\+/, "") !== phone.replace(/^\+/, ""))
          throw new Error("Telegram is waiting for a code for a different phone number");
        await td.invoke({ _: "checkAuthenticationCode", code });
        state = await td.invoke({ _: "getAuthorizationState" });
      } else if (state._ === "authorizationStateWaitEmailCode" && hash !== "tdlib:qr") {
        await td.invoke({ _: "checkAuthenticationEmailCode", code: { _: "emailAddressAuthenticationCode", code } });
        state = await td.invoke({ _: "getAuthorizationState" });
      }
      if (state._ === "authorizationStateWaitPassword") {
        if (!password) throw new Error("SESSION_PASSWORD_NEEDED");
        await td.invoke({ _: "checkAuthenticationPassword", password });
        state = await td.invoke({ _: "getAuthorizationState" });
      }
      if (state._ === "authorizationStateWaitRegistration") throw new Error("TELEGRAM_REGISTRATION_REQUIRED");
      if (state._ !== "authorizationStateReady") throw new Error("Telegram is not waiting for a login code");
      await waitForSession(waitForPhase("ready", "closed"));
      const current = await ready();
      if (hash === "tdlib:qr") {
        const me = await current.invoke({ _: "getMe" });
        if (me.phone_number.replace(/^\+/, "") !== phone.replace(/^\+/, "")) throw new Error("QR_ACCOUNT_MISMATCH");
      }
      return { session: `tdlib:${accountId}`, userId, displayName, username };
    },
    async dialogs() {
      const current = await ready();
      const ids = new Set<number>();
      for (const chatList of [{ _: "chatListMain" } as const, { _: "chatListArchive" } as const]) {
        while (true) {
          try { await current.invoke({ _: "loadChats", chat_list: chatList, limit: 100 }); }
          catch (error) {
            if (/\b404\b/.test(String(error))) break;
            throw error;
          }
        }
        const chats = await current.invoke({ _: "getChats", chat_list: chatList, limit: 1_000_000 });
        for (const id of chats.chat_ids) ids.add(id);
      }
      const result: TelegramDialog[] = [];
      const all = [...ids];
      for (let offset = 0; offset < all.length; offset += 25) {
        const batch = await Promise.all(all.slice(offset, offset + 25).map((id) => current.invoke({ _: "getChat", chat_id: id }) as Promise<TdChat>));
        const dialogs = await Promise.all(batch.map(async (chat): Promise<TelegramDialog | null> => {
          if (chat.type._ !== "chatTypeBasicGroup" && chat.type._ !== "chatTypeSupergroup") return null;
          const group = chat.type._ === "chatTypeSupergroup"
            ? await current.invoke({ _: "getSupergroup", supergroup_id: chat.type.supergroup_id }).catch(() => null) : null;
          const groupUsername = group?.usernames?.active_usernames[0] ?? null;
          let inviteLink: string | null = null;
          if (!groupUsername && !(chat.type._ === "chatTypeSupergroup" && chat.type.is_channel)) {
            try {
              const info = chat.type._ === "chatTypeSupergroup"
                ? await current.invoke({ _: "getSupergroupFullInfo", supergroup_id: chat.type.supergroup_id })
                : await current.invoke({ _: "getBasicGroupFullInfo", basic_group_id: chat.type.basic_group_id });
              if (info.invite_link && !info.invite_link.is_revoked && (!info.invite_link.expiration_date || info.invite_link.expiration_date > Date.now() / 1000))
                inviteLink = info.invite_link.invite_link;
            } catch { /* A member may not have permission to view an invite link. */ }
          }
          return { chatId: String(chat.id), title: chat.title, username: groupUsername, inviteLink, kind: chat.type._ === "chatTypeSupergroup" && chat.type.is_channel ? "channel" : "group" };
        }));
        result.push(...dialogs.filter((dialog): dialog is TelegramDialog => dialog !== null));
      }
      return result;
    },
    async canPost(target) {
      const current = await ready(), id = chatId(target), chat = await current.invoke({ _: "getChat", chat_id: id });
      const me = await current.invoke({ _: "getMe" });
      const member = await current.invoke({ _: "getChatMember", chat_id: id, member_id: { _: "messageSenderUser", user_id: me.id } });
      if (chat.type._ === "chatTypeSupergroup" && chat.type.is_channel) return false;
      if (member.status._ === "chatMemberStatusCreator") return true;
      if (member.status._ === "chatMemberStatusAdministrator")
        return chat.type._ !== "chatTypeSupergroup" || !chat.type.is_channel || member.status.rights.can_post_messages;
      if (chat.type._ === "chatTypeSupergroup" && chat.type.is_channel) {
        return false;
      }
      if (member.status._ === "chatMemberStatusRestricted") return member.status.is_member && member.status.permissions.can_send_basic_messages;
      return member.status._ === "chatMemberStatusMember" && chat.permissions.can_send_basic_messages;
    },
    async sendMessage(target, message, entities) {
      const current = await ready();
      const formatted = { _: "formattedText" as const, text: message, entities: entities?.length ? tdEntities(entities) : [] };
      const sent = await current.invoke({ _: "sendMessage", chat_id: chatId(target), input_message_content: { _: "inputMessageText", text: userPremium ? formatted : withStandardEmoji(formatted), clear_draft: false } });
      await confirmed(sent);
    },
    async copyMessage(target, sourceChat, messageId, requiresPremium) {
      const current = await ready();
      const { sourceId, tdMessageId } = await archiveMessage(current, sourceChat, messageId);
      if (requiresPremium && !userPremium) {
        const source = await current.invoke({ _: "getMessage", chat_id: sourceId, message_id: tdMessageId }).catch((error: unknown) => {
          if (/\b(?:chat|message) (?:is )?not found\b/i.test(String(error)))
            throw new Error("Chat to forward messages from not found", { cause: error });
          throw error;
        });
        const content = standardEmojiCopy(source.content, sourceId, tdMessageId);
        if (!content) throw new Error("Connected Telegram account needs Premium to send custom emoji in this post. Choose a Premium account or replace the post.");
        const sent = await current.invoke({ _: "sendMessage", chat_id: chatId(target), input_message_content: content });
        await confirmed(sent);
        return;
      }
      const copied = await current.invoke({ _: "forwardMessages", chat_id: chatId(target), from_chat_id: sourceId, message_ids: [tdMessageId], send_copy: true, remove_caption: false });
      if (!copied.messages[0]) throw new Error("Telegram could not copy this message");
      await confirmed(copied.messages[0]);
    },
    async forwardMessage(target, sourceChat, messageId) {
      const current = await ready();
      const { sourceId, tdMessageId } = await archiveMessage(current, sourceChat, messageId);
      const source = await readArchivedForward(current, sourceChat, sourceId, tdMessageId, userId);
      if (!source.forward_info) throw new Error("The archived post has no forward attribution. Reimport the forwarded message.");
      const forwarded = await current.invoke({ _: "forwardMessages", chat_id: chatId(target), from_chat_id: sourceId, message_ids: [tdMessageId], send_copy: false, remove_caption: false });
      if (!forwarded.messages[0]) throw new Error("Telegram could not forward this archived post. Check forwarding permissions and destination access.");
      await confirmed(forwarded.messages[0]);
    },
    async sendInline(target, query) {
      const current = await ready();
      const bot = await current.invoke({ _: "searchPublicChat", username: config.botUsername.replace(/^@/, "") });
      const results = await current.invoke({ _: "getInlineQueryResults", bot_user_id: bot.id, chat_id: chatId(target), query, offset: "" });
      const result = results.results[0];
      const expectedId = /^campaign:(\d+)$/.exec(query)?.[1];
      if (!expectedId || results.results.length !== 1 || !result || result.id !== expectedId) throw new Error("inline campaign result unavailable");
      const sent = await current.invoke({ _: "sendInlineQueryResultMessage", chat_id: chatId(target), query_id: results.inline_query_id, result_id: result.id, hide_via_bot: false });
      await confirmed(sent);
    },
    async logout() {
      const current = client;
      if (current && !current.isClosed()) {
        await waitForSession(firstAuth).catch(async (error: unknown) => {
          await current.close().catch(() => undefined);
          throw error;
        });
      }
      const authorized = currentPhase() === "ready";
      for (const waiter of phaseWaiters.splice(0)) waiter.resolve();
      for (const waiter of sendWaiters.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("sender client closed")); }
      sendWaiters.clear();
      sendResults.clear();
      setPhase("closed");
      if (!current || current.isClosed()) { client = null; rmSync(directory, { recursive: true, force: true }); return; }
      let loggedOut = !authorized;
      try {
        if (authorized) { await current.invoke({ _: "logOut" }); loggedOut = true; }
      } finally {
        try { await current.close(); }
        finally {
          client = null;
          if (loggedOut) rmSync(directory, { recursive: true, force: true });
        }
      }
    },
    async close() {
      const current = client;
      for (const waiter of phaseWaiters.splice(0)) waiter.resolve();
      for (const waiter of sendWaiters.values()) { clearTimeout(waiter.timer); waiter.reject(new Error("sender client closed")); }
      sendWaiters.clear();
      sendResults.clear();
      setPhase("closed");
      if (current && !current.isClosed()) await current.close();
      client = null;
    },
  };
}

export class FakeTelegramAdapter implements TelegramAdapter {
  readonly sent: Array<{ chatId: string; message: string }> = [];
  readonly inlineSent: Array<{ chatId: string; query: string }> = [];
  readonly groups: TelegramDialog[] = [];
  async sendCode(_phone: string): Promise<{ phoneCodeHash: string }> { return { phoneCodeHash: "fake-hash" }; }
  async resendCode(): Promise<CodeDelivery> { return {}; }
  async startQr(): Promise<QrLogin> { return this.qrStatus(); }
  async qrStatus(): Promise<QrLogin> { return { state: "scan", link: "tg://login?token=test" }; }
  async signIn(_phone: string, _phoneCodeHash: string, _code: string, _password?: string): Promise<{ session: string; userId: number; displayName: string }> { return { session: "fake-session", userId: 1, displayName: "Test Account" }; }
  async resumeSession(): Promise<{ userId: number; displayName: string } | null> { return { userId: 1, displayName: "Test Account" }; }
  async profile(): Promise<{ userId: number; displayName: string }> { return { userId: 1, displayName: "Test Account" }; }
  async dialogs(): Promise<TelegramDialog[]> { return this.groups; }
  async canPost(_chatId: string): Promise<boolean> { return true; }
  async sendMessage(chatId: string, message: string, _entities?: Array<Record<string, unknown>>): Promise<void> { this.sent.push({ chatId, message }); }
  async copyMessage(chatId: string, _sourceChatId: string, _messageId: number): Promise<void> { this.sent.push({ chatId, message: "[copied message]" }); }
  async forwardMessage(chatId: string, _sourceChatId: string, _messageId: number): Promise<void> { this.sent.push({ chatId, message: "[forwarded message]" }); }
  async sendInline(chatId: string, query: string): Promise<void> { this.inlineSent.push({ chatId, query }); }
  async logout(): Promise<void> {}
  async close(): Promise<void> {}
}
