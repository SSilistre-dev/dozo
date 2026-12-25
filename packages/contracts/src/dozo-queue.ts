import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "./threads/thread.js";

/**
 * Why a piece of work waits. `behind_run` is a message held until the run ahead of it ends;
 * `account` is a run every account of which ran out of its usage, until the first opens again.
 */
export const DozoQueueReason = /* @__PURE__ */ (() =>
  z.enum(["bot_busy", "computer_busy", "behind_run", "account"]))();
export type DozoQueueReason = z.infer<typeof DozoQueueReason>;

/**
 * One piece of work that waits, as the caller may see it. `position` is its place in the line of
 * the bot it waits on, from 1. `label` and `waitingFor` name work only when it is the caller's
 * own (a message's start, a routine's name); anyone else's work carries null and `mine: false`.
 * A run's `id` is the run; a message's `id` is the message.
 */
export const DozoQueueItemSchema = /* @__PURE__ */ (() =>
  z.object({
    id: Id,
    kind: z.enum(["run", "message"]),
    botId: Id,
    position: z.number().int().min(1),
    mine: z.boolean(),
    reason: DozoQueueReason,
    waitingFor: z.string().nullable().optional(),
    label: z.string().nullable().optional(),
    /** With `account`: when the run goes on. */
    opensAt: z.string().datetime().optional(),
  }))();
export type DozoQueueItem = z.infer<typeof DozoQueueItemSchema>;

/** The most messages one person keeps queued in one chat. */
export const DOZO_QUEUED_MESSAGES_MAX = 20;

const QueuedText = /* @__PURE__ */ (() =>
  z.string().trim().min(1).max(THREAD_MESSAGE_TEXT_MAX_LENGTH))();

/**
 * A message its writer queued in a bot's chat: not in the chat yet, it is sent as its own turn
 * when the turns ahead of it end. Only its writer sees it, in the order it will be sent.
 */
const DozoQueuedMessageSchema = /* @__PURE__ */ (() =>
  z.object({ id: Id, text: z.string() }))();
export type DozoQueuedMessage = z.infer<typeof DozoQueuedMessageSchema>;

const QueuedTarget = /* @__PURE__ */ (() => z.object({ botId: Id }))();

const dozoQueueContractValue = /* @__PURE__ */ (() => ({
  /** What waits for the bot (or the group's bots), in the order it will start. */
  list: oc
    .input(
      z
        .object({ botId: Id.optional(), groupId: Id.optional() })
        .refine((target) => Boolean(target.botId) !== Boolean(target.groupId)),
    )
    .output(z.object({ items: z.array(DozoQueueItemSchema) })),
  /**
   * Stops waiting for the caller's own queued run or held message. Work that already started,
   * and anyone else's, is answered as not found.
   */
  cancelWaiting: oc
    .input(z.union([z.object({ runId: Id }), z.object({ messageId: Id })]))
    .output(z.object({ cancelled: z.literal(true) })),
  /** The caller's own queued messages in the bot's chat, in the order they will be sent. */
  queued: oc
    .input(QueuedTarget)
    .output(z.object({ messages: z.array(DozoQueuedMessageSchema) })),
  /** Queues a message behind the chat's turns; with no turn under way it is sent at once. */
  enqueue: oc
    .input(QueuedTarget.extend({ text: QueuedText }))
    .output(z.object({ id: Id })),
  /** Rewrites a queued message that has not been sent yet. */
  editQueued: oc.input(z.object({ id: Id, text: QueuedText })).output(z.object({ id: Id })),
  /** Drops a queued message that has not been sent yet. */
  removeQueued: oc.input(z.object({ id: Id })).output(z.object({ removed: z.literal(true) })),
  /** Puts the named queued messages of the caller in this order, in the places they hold. */
  reorderQueued: oc
    .input(QueuedTarget.extend({ ids: z.array(Id).max(DOZO_QUEUED_MESSAGES_MAX) }))
    .output(z.object({ reordered: z.literal(true) })),
  /**
   * Sends a queued message now: into the turn under way when it is the caller's own, as a normal
   * send would, otherwise as the next turn.
   */
  sendQueuedNow: oc.input(z.object({ id: Id })).output(z.object({ sent: z.literal(true) })),
}))();
type DozoQueueShape = typeof dozoQueueContractValue;
/** An interface, so the app contract's type names it instead of spelling it out (TS7056). */
export interface DozoQueueContract extends DozoQueueShape {}
export const dozoQueueContract: DozoQueueContract = dozoQueueContractValue;
