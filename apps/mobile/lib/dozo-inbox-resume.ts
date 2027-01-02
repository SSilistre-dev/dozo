import { currentApiBase, currentSpaceSelectionGeneration, selectedSpaceId } from "./api/api";
import type { SavedServer } from "./api/saved-servers";
import { savedServers } from "./api/saved-servers";
import { serverMenuTarget } from "./api/server-menu";
import type { ParkedAccount } from "./api/server-sessions";
import { currentSessionAccount, parkedAccounts } from "./api/server-sessions";
import {
  currentReadySessionGeneration,
  currentSessionGeneration,
  sessionOnlyInMemory,
} from "./api/session";

type Resume = {
  server: SavedServer;
  account: ParkedAccount;
  spaceId: string;
  generation: number;
  selection: number;
};
let pending: Resume | undefined;

/** Keep the exact menu entries through the SecureStore read. Reusing an address or user ID
 * after removal does not authorize a previous restore. */
export function prepareDozoInboxResume(apiBase: string, requested?: string) {
  const account = parkedAccounts().find(
    (entry) => entry.apiBase === apiBase && (requested === undefined || entry.userId === requested),
  );
  if (!account) return;
  const server = serverMenuTarget(apiBase, savedServers());
  if (!server) return;
  const generation = currentSessionGeneration();
  const selection = currentSpaceSelectionGeneration();
  return (userId: string, spaceId: string) => {
    if (userId !== account.userId || !spaceId) return;
    // The restore advances each once. An intervening change also advances its counter.
    pending = { server, account, spaceId, generation: generation + 1, selection: selection + 1 };
  };
}

/** Called before Home's ready listener. Never wait on the held session or read a token again. */
export function takeDozoInboxResume() {
  if (!pending || currentReadySessionGeneration() !== currentSessionGeneration()) return;
  const { server, account, spaceId, generation, selection } = pending;
  pending = undefined;
  const { apiBase, userId } = account;
  if (
    generation !== currentSessionGeneration() ||
    sessionOnlyInMemory() ||
    currentApiBase() !== apiBase ||
    selection !== currentSpaceSelectionGeneration() ||
    selectedSpaceId() !== spaceId ||
    currentSessionAccount(apiBase)?.userId !== userId ||
    !parkedAccounts().includes(account) ||
    serverMenuTarget(apiBase, savedServers()) !== server
  )
    return;
  return { apiBase, userId, spaceId };
}
