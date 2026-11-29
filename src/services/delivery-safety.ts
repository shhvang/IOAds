import type Database from "better-sqlite3";

const ACCOUNT_GAP_SECONDS = 60;
const GROUP_GAP_SECONDS = 300;
const HOUR = 3600;
const DAY = 24 * HOUR;
const after = (time: string, seconds: number): string => new Date(Date.parse(time) + seconds * 1000).toISOString();

export const senderReady = `NOT EXISTS (
  SELECT 1 FROM senderDeliveryState s WHERE s.telegramUserId=a.telegramUserId
    AND (s.holdReason IS NOT NULL OR s.sendAfter>@time)
) AND NOT EXISTS (
  SELECT 1 FROM accounts linked WHERE linked.telegramUserId=a.telegramUserId AND (
    linked.sendAfter>@time
    OR EXISTS (SELECT 1 FROM deliveries busy WHERE busy.accountId=linked.accountId AND busy.status='claimed')
    OR EXISTS (SELECT 1 FROM adminBroadcastTargets busy WHERE busy.accountId=linked.accountId AND busy.status='claimed')
  )
)`;

export const groupReady = (chat: string): string => `NOT EXISTS (
  SELECT 1 FROM senderGroupPacing p WHERE p.telegramUserId=a.telegramUserId AND p.chatId=${chat} AND p.sendAfter>@time
)`;

function deferSender(db: Database.Database, sender: number, until: string, holdReason: string | null = null): void {
  db.prepare(`INSERT INTO senderDeliveryState(telegramUserId,sendAfter,holdReason) VALUES (?,?,?)
    ON CONFLICT(telegramUserId) DO UPDATE SET sendAfter=MAX(sendAfter,excluded.sendAfter),
    holdReason=COALESCE(excluded.holdReason,holdReason)`).run(sender, until, holdReason);
}

function deferGroup(db: Database.Database, sender: number, chatId: string, until: string): void {
  db.prepare(`INSERT INTO senderGroupPacing(telegramUserId,chatId,sendAfter) VALUES (?,?,?)
    ON CONFLICT(telegramUserId,chatId) DO UPDATE SET sendAfter=MAX(sendAfter,excluded.sendAfter)`).run(sender, chatId, until);
}

// Call inside the same write transaction as the claim. Count attempts, including failed sends.
export function reserveSender(db: Database.Database, sender: number, time: string): void {
  db.prepare("DELETE FROM senderDeliveryAttempts WHERE telegramUserId=? AND attemptedAt<=?").run(sender, after(time, -DAY));
  db.prepare("INSERT INTO senderDeliveryAttempts(telegramUserId,attemptedAt) VALUES (?,?)").run(sender, time);
  const threshold = db.prepare(`SELECT attemptedAt FROM senderDeliveryAttempts
    WHERE telegramUserId=? AND attemptedAt>? ORDER BY attemptedAt DESC LIMIT 1 OFFSET ?`);
  let until = after(time, ACCOUNT_GAP_SECONDS);
  for (const [window, maxAttempts] of [[HOUR, 30], [DAY, 300]] as const) {
    const oldest = threshold.get(sender, after(time, -window), maxAttempts - 1) as { attemptedAt: string } | undefined;
    if (oldest) {
      const windowEnds = after(oldest.attemptedAt, window);
      if (windowEnds > until) until = windowEnds;
    }
  }
  deferSender(db, sender, until);
}

export function recordSenderSuccess(db: Database.Database, sender: number, chatId: string, time: string, accountCooldown = 0, groupCooldown = 0): void {
  deferSender(db, sender, after(time, Math.max(ACCOUNT_GAP_SECONDS, accountCooldown)));
  deferGroup(db, sender, chatId, after(time, Math.max(GROUP_GAP_SECONDS, groupCooldown)));
}

export function telegramWaitSeconds(error: unknown): number | null {
  const waits = String(error).matchAll(/(?:FLOOD_(?:PREMIUM_)?WAIT|SLOWMODE_WAIT)[_ ](\d+)|retry[ _-]after\D*(\d+(?:\.\d+)?)|wait(?: of)?\s+(\d+)/gi);
  let seconds: number | null = null;
  for (const wait of waits) seconds = Math.max(seconds ?? 0, Math.ceil(Number(wait[1] ?? wait[2] ?? wait[3])) + 1);
  return seconds;
}

// Persist Telegram restrictions before releasing the claim so the other pump sees them.
export function recordSenderFailure(db: Database.Database, sender: number, chatId: string, time: string, error: unknown): { handled: boolean; retryAt: string | null } {
  const message = String(error);
  if (/\b(?:PEER_FLOOD|FROZEN_[A-Z_]+|USER_RESTRICTED|USER_DEACTIVATED(?:_BAN)?|PHONE_NUMBER_BANNED)\b|\b(?:account|user) (?:is |was )?(?:frozen|restricted|deactivated)\b|\baccount (?:is |was )?banned\b/i.test(message)) {
    deferSender(db, sender, time, message.slice(0, 500));
    return { handled: true, retryAt: time };
  }
  const wait = telegramWaitSeconds(error);
  if (wait !== null && wait > 1_000_000_000) {
    deferSender(db, sender, time, message.slice(0, 500));
    return { handled: true, retryAt: time };
  }
  if (/SLOWMODE_WAIT|slow[ -]?mode/i.test(message)) {
    const until = after(time, wait ?? HOUR);
    deferGroup(db, sender, chatId, until);
    return { handled: true, retryAt: until };
  }
  if (/USER_BANNED_IN_CHANNEL|CHAT_WRITE_FORBIDDEN|CHAT_SEND_(?:[A-Z_]+_)?FORBIDDEN|CHAT_ADMIN_REQUIRED|CHAT_RESTRICTED|TOPIC_(?:CLOSED|DELETED)|CHANNEL_PRIVATE|not enough rights to send|not allowed to send|have no (?:write access|rights to send)|can't use inline bots in the chat/i.test(message)) {
    deferGroup(db, sender, chatId, after(time, DAY));
    return { handled: true, retryAt: null };
  }
  if (wait !== null || /(?:Telegram|TDLibError:?|^Error:)\s+(?:420|429)\b|\bFLOOD(?:_WAIT)?\b|too many requests|retry[ _-]after/i.test(message)) {
    const until = after(time, Math.max(15 * 60, wait ?? HOUR));
    deferSender(db, sender, until);
    return { handled: true, retryAt: until };
  }
  if (/sender (?:confirmation|request|worker) timeout|sender worker exited/i.test(message)) {
    deferGroup(db, sender, chatId, after(time, HOUR));
    return { handled: true, retryAt: null };
  }
  return { handled: false, retryAt: null };
}
