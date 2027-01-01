import { dozoOffersExtraChats } from "@rakazo/contracts";
import { isRetryableError } from "@rakazo/core";
import type { Directory } from "expo-file-system";
import { File } from "expo-file-system";
import { captureApiRequestContext, currentSpaceSelectionGeneration, rpc } from "./api/api";
import type { MobileSpace } from "./api/mobile-types";
import { dozoSavedChatTarget } from "./dozo-chat-target";

/** The namespace, server, account and Space tuple used by saved chats. */
export function dozoSavedOnServer(scope: string, apiBase: string) {
  try {
    const parts: unknown = JSON.parse(scope);
    return Array.isArray(parts) && parts[1] === apiBase;
  } catch {
    return false;
  }
}

/** Validate the actual queued or stored account copy, ignoring only its refresh times. */
export function dozoInboxMatches(text: string | undefined, fingerprint: string) {
  if (!text) return false;
  try {
    const stored = JSON.parse(text);
    if (stored.active) stored.active.savedAt = 0;
    if (stored.parked) stored.parked.savedAt = 0;
    return JSON.stringify(stored) === fingerprint;
  } catch {
    return false;
  }
}

/** Include copies not loaded into memory yet and those still waiting for the SQLite batch. */
export function dozoSavedExtras(
  scope: string,
  keys: readonly { scope: string; cacheKey: string }[],
  memory: Iterable<{ spaceScope: string; target: string }>,
  directory: Directory,
) {
  const extra = new Set<string>();
  for (const row of keys) {
    if (row.scope === scope && row.cacheKey.startsWith("chat:")) extra.add(row.cacheKey);
  }
  for (const cached of memory) {
    if (cached.spaceScope === scope && cached.target.startsWith("chat:")) extra.add(cached.target);
  }
  try {
    const files = directory.exists ? directory.list() : [];
    for (const file of files) {
      if (!(file instanceof File) || !file.name.endsWith(".json")) continue;
      try {
        const target = decodeURIComponent(file.name.slice(0, -5));
        if (target.startsWith("chat:")) extra.add(target);
      } catch {}
    }
    return { extra, files };
  } catch {
    // A broken fallback folder cannot prevent SQLite and memory from being pruned.
    return { extra, files: null };
  }
}

/** Only the Space's extra-chat list can tell an open chat from an archived one.
 * A transport failure leaves copies of still-visible bots available offline. */
export async function dozoUnlistedChats(
  spaceId: string,
  bots: MobileSpace["bots"],
  targets: ReadonlySet<string>,
  savedBot: (target: string) => string | undefined,
): Promise<string[]> {
  const visible = new Set(bots.filter(dozoOffersExtraChats).map((bot) => bot.id));
  if (!visible.size) return [...targets];
  const selection = currentSpaceSelectionGeneration();
  let removed: string[];
  try {
    // A background cache check must never change the selected Space on a 401.
    const requestContext = await captureApiRequestContext(spaceId);
    const { chats } = await rpc(
      "dozoChats/list",
      {},
      { requestContext, skipSpaceAuthRecovery: true },
    );
    const keep = new Set(
      chats
        .filter((chat) => !chat.archivedAt && visible.has(chat.botId))
        .map((chat) => dozoSavedChatTarget({ chatId: chat.id })),
    );
    removed = [...targets].filter((target) => !keep.has(target));
  } catch (error) {
    removed = isRetryableError(error)
      ? [...targets].filter((target) => !visible.has(savedBot(target) ?? ""))
      : [...targets];
  }
  return selection === currentSpaceSelectionGeneration() ? removed : [];
}
