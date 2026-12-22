import type { Prisma, PrismaClient } from "./database/client.js";
import { storedText } from "./database/text-sanitization.js";
import { requirePermanentApprovals } from "./dozo-command-rules.js";

/**
 * "Allow in this chat" (`dozo_chat_allows`): what a member allowed on an approval card for their
 * later runs in that one chat. Each row is the target the card's "Always allow" would have saved
 * (anchored rules in threads/thread-ask.ts); the run's gate reads them as allow rules of that run
 * only (packages/adapters/src/dozo-chat-allow.ts). Never an approval rule, so Settings never lists
 * one.
 */

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw"> | Prisma.TransactionClient;

/** One allowed target, as the table's check keeps it. */
type DozoChatAllowTarget = {
  matchKind: "tool" | "site" | "connection_tool";
  matchValue: string;
};

/** Saves one target for the member in the chat, once; refused as a permanent approval would be. */
export async function saveDozoChatAllow(
  tx: Prisma.TransactionClient,
  chat: { threadId: string; userId: string; spaceId: string },
  target: { matchKind: string; matchValue: string },
): Promise<void> {
  await requirePermanentApprovals(tx, chat.spaceId);
  // Stored as the approval rule it stands for would be, so it matches the same calls.
  const value = storedText(target.matchValue, "matchValue");
  await tx.$executeRaw`
    INSERT INTO dozo_chat_allows ("threadId", "userId", "spaceId", "matchKind", "matchValue")
    VALUES (${chat.threadId}, ${chat.userId}, ${chat.spaceId}, ${target.matchKind}, ${value})
    ON CONFLICT DO NOTHING`;
}

/** How an "Allow in this chat" answer saves each target; any other answer saves as upstream does. */
export function dozoChatAllowSaver(
  tx: Prisma.TransactionClient,
  input: { answer: string; threadId: string; spaceId: string },
  userId: string,
) {
  if (input.answer !== "allow_chat") return undefined;
  const { threadId, spaceId } = input;
  return (target: { matchKind: string; matchValue: string }) =>
    saveDozoChatAllow(tx, { threadId, userId, spaceId }, target);
}

/** What the member allowed in this chat, for their run's gate there. */
export function listDozoChatAllows(
  db: Pick<PrismaClient, "$queryRaw">,
  key: { threadId: string; userId: string },
): Promise<DozoChatAllowTarget[]> {
  return db.$queryRaw<DozoChatAllowTarget[]>`
    SELECT "matchKind", "matchValue" FROM dozo_chat_allows
    WHERE "threadId" = ${key.threadId} AND "userId" = ${key.userId}`;
}

/** Ends every member's allows in the chat, as archiving it does. */
export async function clearDozoChatAllows(db: Db, threadId: string): Promise<void> {
  await db.$executeRaw`DELETE FROM dozo_chat_allows WHERE "threadId" = ${threadId}`;
}
