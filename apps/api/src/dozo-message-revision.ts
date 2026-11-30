import { wakeRun } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError, MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import {
  IsolationError,
  readBackupReplies,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withDozoChatBot,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { assertTeachingSendAllowed } from "./bots/taught-skills.js";
import { dozoMessagePinRoutes } from "./dozo-message-pins.js";
import { loadRevisionHistory } from "./dozo-message-revision-history.js";
import type { Revision } from "./dozo-message-revision-plan.js";
import { planRevision, revisableOf, withBackupReplies } from "./dozo-message-revision-plan.js";
import type { Confirmed } from "./dozo-message-revision-rewind.js";
import { reviseInTransaction } from "./dozo-message-revision-rewind.js";
import type { RouterContext } from "./routes/context.js";
import { botsRunOwnModels, modelSetup } from "./routes/shared.js";
import { resolveThreadTarget } from "./threads/thread-target.js";

export {
  loadRevisionHistory,
  QUIET_EVENT_TYPES,
  REVISION_TURNS,
} from "./dozo-message-revision-history.js";
export { planRevision, revisableOf, withBackupReplies } from "./dozo-message-revision-plan.js";
export { MessageNotRevisableError, reviseInTransaction } from "./dozo-message-revision-rewind.js";

export function dozoMessagesRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;

  /** A direct chat with a bot they can reach, main or extra; group and helper chats are not. */
  async function directThread(actor: Actor, threadId: string) {
    const thread = await withDozoChatBot(
      deps.prisma,
      threadId,
      await deps.prisma.thread.findFirst({
        where: { id: threadId, spaceId: actor.spaceId },
        select: { id: true, botId: true, groupId: true, historyCompactedUpToSeq: true },
      }),
    );
    if (!thread?.botId) throw new IsolationError();
    // The bot's own visibility rules decide who may reach its chat, main or extra.
    const target = await resolveThreadTarget(deps.prisma, actor, {
      chatBotId: thread.botId,
      chatId: threadId,
    });
    if (target.threadId !== threadId) throw new IsolationError();
    return { ...thread, botId: thread.botId };
  }

  /**
   * Whether the Space's memory learns from each finished turn: then no turn can be taken back. A
   * provider that cannot be read counts as learning, so nothing is offered rather than an error.
   */
  async function learnsTurns(spaceId: string) {
    const configured = await bestEffort(
      "message revision memory provider",
      deps.memoryProviders.resolve(spaceId),
    );
    return configured === undefined || Boolean(configured?.provider.retainConversation);
  }

  async function revise(
    actor: Actor,
    threadId: string,
    messageId: string,
    revision: Revision,
    confirmed: Confirmed,
  ) {
    const { botId } = await directThread(actor, threadId);
    const learns = await learnsTurns(actor.spaceId);
    const setup = await modelSetup(deps, actor);
    if (setup.needsModel && !(await botsRunOwnModels(deps, actor, [botId])))
      throw new ClientError("BAD_REQUEST", MODEL_REQUIRED_SEND_ERROR);
    await assertTeachingSendAllowed(deps.prisma, actor.spaceId, botId);
    const committed = await deps.prisma.$transaction(
      (tx) =>
        reviseInTransaction(tx, {
          actor,
          threadId,
          botId,
          messageId,
          revision,
          confirmed,
          learnsTurns: learns,
        }),
      THREAD_LOCK_TRANSACTION_OPTIONS,
    );
    // Committed: a missed signal must not report the change as failed or leave the run asleep.
    await wakeRun(deps.jobs, committed.runId);
    if (committed.pinnedBy.length > 0)
      await bestEffort(
        "message revision pins signal",
        deps.events.publishRosterChange?.({ userIds: committed.pinnedBy }),
      );
    await bestEffort("message revision signal", deps.events.notify(threadId, committed.seq));
    await bestEffort(
      "message revision runs signal",
      deps.events.publishSpaceChange?.(actor.spaceId, "runs"),
    );
    return { runId: committed.runId };
  }

  return {
    dozoMessages: {
      revisable: authed.dozoMessages.revisable.handler(async ({ context, input }) => {
        const thread = await directThread(context.actor, input.threadId);
        const { userId, spaceId } = context.actor;
        const caller = { userId, learnsTurns: await learnsTurns(spaceId) };
        const history = await deps.prisma.$transaction((tx) =>
          loadRevisionHistory(tx, thread, caller),
        );
        return withBackupReplies(
          revisableOf(planRevision(history, userId), history.lastMessageId),
          await readBackupReplies(deps.prisma, thread.id, userId),
        );
      }),
      edit: authed.dozoMessages.edit.handler(({ context, input }) =>
        revise(
          context.actor,
          input.threadId,
          input.messageId,
          { kind: "edit", text: input.text },
          input.confirmed,
        ),
      ),
      regenerate: authed.dozoMessages.regenerate.handler(({ context, input }) =>
        revise(
          context.actor,
          input.threadId,
          input.messageId,
          { kind: "regenerate" },
          input.confirmed,
        ),
      ),
      ...dozoMessagePinRoutes(ctx),
    },
  };
}
