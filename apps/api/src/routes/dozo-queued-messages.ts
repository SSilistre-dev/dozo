import { dozoStartQueued, queueStartJob, wakeRun } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError, MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import {
  createPendingSteeringRun,
  editQueuedMessage,
  enqueueMessage,
  listQueuedMessages,
  loadSpaceContentKeys,
  removeQueuedMessage,
  reorderQueuedMessages,
  sendQueuedMessageNow,
} from "@rakazo/db";
import { assertTeachingSendAllowed } from "../bots/taught-skills.js";
import { resolveThreadTarget } from "../threads/thread-target.js";
import type { RouterContext } from "./context.js";
import { botsRunOwnModels, modelSetup } from "./shared.js";

class QueuedMessageModelRequiredError extends ClientError {
  constructor() {
    super("BAD_REQUEST", MODEL_REQUIRED_SEND_ERROR);
  }
}

/**
 * The caller's queued messages in a bot's chat. Every change is announced on the Space's runs
 * signal, which the clients already re-read the line on.
 */
export function queuedMessageRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;

  /** The caller's chat with the bot, as a send reaches it. */
  async function botChat(actor: Actor, botId: string) {
    const target = await resolveThreadTarget(deps.prisma, actor, { botId });
    return { spaceId: actor.spaceId, threadId: target.threadId, botId };
  }

  /** A queued message is sent later on its own, so it passes a send's checks when it is queued. */
  async function assertSendable(actor: Actor, botId: string) {
    const setup = await modelSetup(deps, actor);
    if (setup.needsModel && !(await botsRunOwnModels(deps, actor, [botId])))
      throw new QueuedMessageModelRequiredError();
    await assertTeachingSendAllowed(deps.prisma, actor, botId);
  }

  const changed = (actor: Actor) => deps.events.publishSpaceChange?.(actor.spaceId, "runs");
  const own = (actor: Actor, id: string) => ({ id, spaceId: actor.spaceId, userId: actor.userId });

  return {
    queued: authed.dozoQueue.queued.handler(async ({ context, input }) => {
      const chat = await botChat(context.actor, input.botId);
      await loadSpaceContentKeys(deps.prisma, chat.spaceId);
      const messages = await listQueuedMessages(deps.prisma, {
        ...chat,
        userId: context.actor.userId,
      });
      return { messages };
    }),
    enqueue: authed.dozoQueue.enqueue.handler(async ({ context, input }) => {
      const chat = await botChat(context.actor, input.botId);
      await assertSendable(context.actor, chat.botId);
      await loadSpaceContentKeys(deps.prisma, chat.spaceId);
      const queued = await enqueueMessage(
        deps.prisma,
        { ...chat, userId: context.actor.userId, text: input.text },
        (tx) => deps.jobs.enqueueIn(tx, queueStartJob(chat)),
      );
      // A free chat sends it at once; a busy one when its turn ends.
      await dozoStartQueued(deps, chat);
      await changed(context.actor);
      return { id: queued.id };
    }),
    editQueued: authed.dozoQueue.editQueued.handler(async ({ context, input }) => {
      await loadSpaceContentKeys(deps.prisma, context.actor.spaceId);
      await editQueuedMessage(deps.prisma, own(context.actor, input.id), input.text);
      await changed(context.actor);
      return { id: input.id };
    }),
    removeQueued: authed.dozoQueue.removeQueued.handler(async ({ context, input }) => {
      await removeQueuedMessage(deps.prisma, own(context.actor, input.id));
      await changed(context.actor);
      return { removed: true as const };
    }),
    reorderQueued: authed.dozoQueue.reorderQueued.handler(async ({ context, input }) => {
      const chat = await botChat(context.actor, input.botId);
      await reorderQueuedMessages(
        deps.prisma,
        { ...chat, userId: context.actor.userId },
        input.ids,
      );
      await changed(context.actor);
      return { reordered: true as const };
    }),
    sendQueuedNow: authed.dozoQueue.sendQueuedNow.handler(async ({ context, input }) => {
      await loadSpaceContentKeys(deps.prisma, context.actor.spaceId);
      const sent = await sendQueuedMessageNow(
        deps.prisma,
        own(context.actor, input.id),
        createPendingSteeringRun,
      );
      await deps.events.notify(sent.chat.threadId, sent.seq);
      if (sent.runId) await wakeRun(deps.jobs, sent.runId);
      await changed(context.actor);
      return { sent: true as const };
    }),
  };
}
