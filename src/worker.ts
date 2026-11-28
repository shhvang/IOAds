import { config } from "./config.js";
import { createTelegramAdapter, type TelegramAdapter } from "./telegram.js";

type Request = { id: number; accountId: string; useBackupClient: boolean; method: keyof TelegramAdapter; args: unknown[] };
type Entry = { adapter: TelegramAdapter; useBackupClient: boolean; active: number; lastUsed: number; sendTail: Promise<unknown> };
const entries = new Map<string, Entry>();

function entryFor(accountId: string, useBackupClient: boolean): Entry {
  let entry = entries.get(accountId);
  if (!entry) {
    entry = { adapter: createTelegramAdapter(accountId, useBackupClient), useBackupClient, active: 0, lastUsed: Date.now(), sendTail: Promise.resolve() };
    entries.set(accountId, entry);
  }
  if (entry.useBackupClient !== useBackupClient) throw new Error("The previous Telegram client is still closing. Try again shortly.");
  entry.lastUsed = Date.now();
  return entry;
}

async function handle(request: Request): Promise<void> {
  let entry: Entry | undefined;
  try {
    entry = entryFor(request.accountId, request.useBackupClient);
    entry.active += 1;
    const current = entry;
    const invoke = () => (current.adapter[request.method] as (...args: unknown[]) => Promise<unknown>)(...request.args);
    const isSend = request.method === "sendMessage" || request.method === "copyMessage" || request.method === "forwardMessage" || request.method === "sendInline";
    const value = isSend ? await (current.sendTail = current.sendTail.then(invoke, invoke)) : await invoke();
    process.send?.({ id: request.id, ok: true, value });
  } catch (error) {
    process.send?.({ id: request.id, ok: false, error: String(error) });
  } finally {
    if (entry && entries.get(request.accountId) === entry && (request.method === "logout" || request.method === "close")) entries.delete(request.accountId);
    if (entry) { entry.active -= 1; entry.lastUsed = Date.now(); }
  }
}

process.on("message", (message: Request) => { void handle(message); });
process.on("disconnect", () => {
  for (const entry of entries.values()) void entry.adapter.close().catch(() => undefined);
  setTimeout(() => process.exit(0), 2_000).unref();
});
setInterval(() => {
  for (const [accountId, entry] of entries) {
    if (entry.active || Date.now() - entry.lastUsed < config.workerIdleMs) continue;
    entries.delete(accountId);
    void entry.adapter.close().catch(() => undefined);
  }
}, 60_000).unref();

process.once("SIGTERM", () => {
  for (const entry of entries.values()) void entry.adapter.close().catch(() => undefined);
  setTimeout(() => process.exit(0), 5_000).unref();
});
