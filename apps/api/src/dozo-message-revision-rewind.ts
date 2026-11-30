import type { Actor, DozoRevisionConfirmed, MessageBlock } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  appendEventInTransaction,
  loadMessageAuthor,
  runAsSystemInTransaction,
  spaceTakesWork,
} from "@rakazo/db";
import { buildSendPrompt } from "./content/artifacts.js";
import { loadRevisionHistory } from "./dozo-message-revision-history.js";
import type { Revision } from "./dozo-message-revision-plan.js";
import { planRevision } from "./dozo-message-revision-plan.js";

// The change itself: under the thread's lock, what the person confirmed goes and a new run starts
// (dozo-message-revision.ts).

const MESSAGE_EVENT_TYPES = ["thread.message.created", "thread.message.updated"];

export class MessageNotRevisableError extends ClientError {
  constructor() {
    super("CONFLICT", "This message can no longer be changed.", "MESSAGE_NOT_REVISABLE");
  }
}

/** What the person confirmed would go: how many messages, and the newest of them. */
export type Confirmed = DozoRevisionConfirmed | undefined;

/**
 * Under the thread's row lock, as every message writer takes it, so no send, reply or clear lands
 * between the check and the change. Everything after the message goes, the replies to it and any
 * later turns, with their events, so their words stay nowhere in the chat; the old runs stay for
 * usage and history. A new run starts from the same message, as a send would.
 */
export async function reviseInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    actor: Actor;
    threadId: string;
    botId: string;
    messageId: string;
    revision: Revision;
    confirmed: Confirmed;
    learnsTurns: boolean;
  },
): Promise<{ runId: string; seq: number; pinnedBy: string[] }> {
  const { actor, threadId, botId, revision } = input;
  if (!(await spaceTakesWork(tx, actor.spaceId))) throw new MessageNotRevisableError();
  const thread = await tx.thread.update({
    where: { id: threadId },
    data: { nextMessageSeq: { increment: 0 } },
    select: {
      id: true,
      nextMessageSeq: true,
      historyCompactedUpToSeq: true,
      historyCompactionRetryAfterSeq: true,
    },
  });
  const caller = { userId: actor.userId, learnsTurns: input.learnsTurns };
  const history = await loadRevisionHistory(tx, thread, caller);
  const target = planRevision(history, actor.userId).find(
    (each) => each.kind === revision.kind && each.messageId === input.messageId,
  );
  if (!target) throw new MessageNotRevisableError();
  const { message } = target.turn;
  // The turns are newest first: every message after this one, oldest first.
  const removed = history.turns
    .slice(0, history.turns.indexOf(target.turn) + 1)
    .reverse()
    .flatMap((turn) => (turn === target.turn ? turn.replies : [turn.message, ...turn.replies]));
  const removedIds = removed.map((each) => each.id);
  // Exactly what the person confirmed, read before anything new arrived: a turn that came and
  // finished meanwhile would go too. A client that sends nothing confirmed only its newest turn.
  const { confirmed } = input;
  const ok = confirmed
    ? confirmed.removes === removed.length &&
      confirmed.lastMessageId === (removed.at(-1)?.id ?? null)
    : !target.earlier;
  if (!ok) throw new MessageNotRevisableError();
  if (removedIds.length > 0) {
    // Hold what goes, so no pin can land on it before the delete, then read every member's pins
    // on it again: another member's pin added since the plan stops the change.
    await tx.$queryRaw`SELECT "id" FROM messages WHERE "id" = ANY(${removedIds}) FOR UPDATE`;
    const pins = await runAsSystemInTransaction(
      tx,
      "pins on what a rewind removes",
      () =>
        tx.$queryRaw<Array<{ userId: string }>>`
        SELECT "userId" FROM dozo_message_pins WHERE "messageId" = ANY(${removedIds})`,
    );
    if (pins.some((pin) => pin.userId !== actor.userId)) throw new MessageNotRevisableError();
  }
  // What was removed is the thread's tail, so the next message takes the first freed seq: the
  // history stays gapless (compaction and paging stop at a gap) and the new reply reads as unread
  // again. Compaction has not reached it (planRevision refuses a message in its summary), and the
  // rewind count makes a summary begun before now, over messages that are gone, land nowhere. A
  // summary that was too long waits for as many new messages as it did before.
  const nextMessageSeq = message.seq + 1;
  const retry = thread.historyCompactionRetryAfterSeq;
  await tx.thread.update({
    where: { id: threadId },
    data: {
      nextMessageSeq,
      dozoRewinds: { increment: 1 },
      historyCompactionRetryAfterSeq:
        retry === null ? null : retry - (thread.nextMessageSeq - nextMessageSeq),
    },
  });
  await tx.threadRead.updateMany({
    where: { threadId, lastReadSeq: { gt: message.seq } },
    data: { lastReadSeq: message.seq },
  });
  // Only the caller's own pins can be on what goes: they read their pins again.
  const pinnedBy = removed.some((each) => each.pinnedByCaller) ? [actor.userId] : [];
  const revisedIds = revision.kind === "edit" ? [message.id, ...removedIds] : removedIds;
  await tx.message.deleteMany({ where: { id: { in: removedIds } } });
  await tx.event.deleteMany({
    where: {
      threadId,
      type: { in: MESSAGE_EVENT_TYPES },
      OR: revisedIds.map((id) => ({ payload: { path: ["messageId"], equals: id } })),
    },
  });
  let seq = -1;
  const append = async (payload: Record<string, unknown>) => {
    const event = await appendEventInTransaction(tx, {
      spaceId: actor.spaceId,
      threadId,
      botId,
      type: "thread.message.updated",
      payload,
    });
    seq = event.seq;
  };
  // Clients drop a removed message at once; one that does not know the flag reads it again later.
  for (const id of removedIds) await append({ messageId: id, removed: true });
  if (revision.kind === "edit") {
    const blocks: MessageBlock[] = [{ kind: "text", text: revision.text }];
    await tx.message.update({ where: { id: message.id }, data: { blocks } });
    // The old run's message events went above, the message's own among them: this one replaces it.
    await append({
      messageId: message.id,
      role: "user",
      seq: message.seq,
      blocks,
      author: await loadMessageAuthor(tx, actor.userId),
    });
  }
  const task = await tx.task.create({
    data: {
      spaceId: actor.spaceId,
      botId,
      threadId,
      userId: actor.userId,
      prompt: revision.kind === "edit" ? buildSendPrompt(revision.text, []) : target.run.taskPrompt,
      status: "queued",
    },
  });
  const run = await tx.run.create({
    data: {
      spaceId: actor.spaceId,
      botId,
      threadId,
      taskId: task.id,
      userId: actor.userId,
      status: "queued",
      trigger: "user",
      sourceMessageId: message.id,
    },
  });
  // A message sent from the app points at the run that answers it.
  await tx.message.updateMany({
    where: { id: message.id, runId: target.run.id },
    data: { runId: run.id },
  });
  return { runId: run.id, seq, pinnedBy };
}
