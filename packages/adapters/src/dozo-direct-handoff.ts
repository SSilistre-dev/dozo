import {
  botMessageHopExhausted,
  redactSecrets,
  resolveBotAddress,
  sanitizeMessagingLabel,
} from "@rakazo/core";
import {
  DIRECT_HANDOFF_LINE_REQUIRED,
  DIRECT_HANDOFF_OWN_BOTS_ONLY,
  directHandoffDoneNote,
  directHandoffTaskPrompt,
} from "./dozo-direct-handoff.prompt.js";
import type { HandoffBlock } from "./dozo-direct-handoff-chain.js";
import { DELIVERY_PREFIX, HANDOFF_CHAIN_MAX, handoffChain } from "./dozo-direct-handoff-chain.js";
import { commitHandoff, refusal } from "./dozo-direct-handoff-commit.js";
import { recentConversation } from "./dozo-direct-handoff-conversation.js";
import { unresolvedBotError } from "./messaging/bot-messages.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";
import type { AttachmentBlock } from "./runs/tools/run-tools-files.js";
import { wakeRun } from "./runs/wakeups/wake-run.js";

export {
  HANDOFF_CONTEXT_CHARS,
  HANDOFF_CONTEXT_MESSAGES,
  recentConversation,
} from "./dozo-direct-handoff-conversation.js";

/** The handing bot's one line to the user. */
export const HANDOFF_LINE_CHARS = 280;

/** The file and message checks message_group already uses (run-tools-messaging.ts). */
export type DirectHandoffKit = {
  messageError: (ctx: RunContext, message: unknown) => string | undefined;
  prepareSentFiles: (
    ctx: RunContext,
    call: ToolCall,
    recipient: { botId?: string; name?: string },
  ) => Promise<
    { error: string } | { files: AttachmentBlock[]; sharedPaths: string[]; recipientId?: string }
  >;
  deliveredMessage: (
    ctx: RunContext,
    message: unknown,
    sharedPaths: string[],
  ) => { error: string } | { message: string };
};

type Chain = Awaited<ReturnType<typeof handoffChain>>;

const optional = (value: unknown) => (value ? String(value) : undefined);

/**
 * message_group naming a bot from a one-to-one chat, with no group: another of the user's own
 * bots takes the conversation over in its own chat. Both chats get the handoff, the next bot starts at once with
 * the note, the files and the latest messages, and this bot's turn ends with its one line.
 */
export async function dozoDirectHandoff(
  ctx: RunContext,
  call: ToolCall,
  kit: DirectHandoffKit,
): Promise<unknown> {
  const { deps, run, bot } = ctx;
  const { args } = call;
  const source = await handoffChain(deps.prisma, run.sourceMessageId);
  if (!source.intact) {
    return call.finish({ error: "cannot verify the handoff chain; finish the work yourself" });
  }
  if (!canHandOver(ctx, source)) {
    return call.finish({
      error:
        "group_id or group_name is required here: only a turn the user started in their own chat with you in the app, or one a handoff started, can hand the chat to another bot",
    });
  }
  const invalid = kit.messageError(ctx, args.message);
  if (invalid) return call.finish({ error: invalid });
  const line = redactSecrets(String(args.user_message ?? ""), ctx.secrets)
    .trim()
    .split("\n")[0]!
    .slice(0, HANDOFF_LINE_CHARS)
    .trim();
  if (!line) return call.finish({ error: DIRECT_HANDOFF_LINE_REQUIRED });
  const candidates = await deps.prisma.bot.findMany({
    where: { spaceId: run.spaceId, userId: run.userId, archivedAt: null },
    select: { id: true, name: true, thread: { select: { id: true } } },
  });
  const target = resolveBotAddress(candidates, {
    botId: optional(args.bot_id),
    name: optional(args.confirm_name),
  });
  if (!target) {
    return call.finish({
      error: `${unresolvedBotError(candidates, bot.id)}. ${DIRECT_HANDOFF_OWN_BOTS_ONLY}`,
    });
  }
  if (target.id === bot.id) return call.finish({ error: "cannot hand off to yourself" });
  if (!target.thread) return call.finish({ error: `${target.name} has no chat to hand over to` });
  if (source.bots.includes(target.id)) {
    return call.finish({
      error: `${target.name} already had this in the current handoff chain. Finish it yourself or tell the user.`,
    });
  }
  if (source.handoffs >= HANDOFF_CHAIN_MAX) {
    return call.finish({
      error: `this work was already handed on ${HANDOFF_CHAIN_MAX} times since the user last wrote; finish it yourself or tell the user`,
    });
  }
  if (botMessageHopExhausted(source.hop)) {
    return call.finish({
      error: "handoff limit reached for this chain; finish the work yourself or tell the user",
    });
  }
  const done = () => {
    ctx.state.handedOff = true;
    return call.finish({
      ok: true,
      botId: target.id,
      name: target.name,
      note: directHandoffDoneNote(target.name),
    });
  };
  const handoff = {
    targetId: target.id,
    targetThreadId: target.thread.id,
    // Names the handing run, so the next bot can trace the chain back (handoffChain).
    deliveryKey: `${DELIVERY_PREFIX}${run.id}:${call.effectKey}`,
  };
  // Checked before any file is copied for the next bot, and again inside the transaction.
  const early = await refusal(deps.prisma, ctx, handoff);
  if (early && "error" in early) return call.finish({ error: early.error });
  if (early) return done();
  const stored = await kit.prepareSentFiles(ctx, call, { botId: target.id });
  if ("error" in stored) return call.finish({ error: stored.error });
  const delivered = kit.deliveredMessage(ctx, args.message, stored.sharedPaths);
  if ("error" in delivered) return call.finish({ error: delivered.error });
  const block: HandoffBlock = {
    kind: "handoff",
    fromBotId: bot.id,
    toBotId: target.id,
    text: delivered.message.trim(),
    hop: source.hop,
  };
  const conversation = await recentConversation(deps.prisma, run.threadId, bot);
  const committed = await commitHandoff(ctx, {
    ...handoff,
    block,
    line,
    files: stored.files,
    taskPrompt: directHandoffTaskPrompt({
      fromName: sanitizeMessagingLabel(bot.name),
      note: block.text,
      conversation: redactSecrets(conversation, ctx.secrets),
    }),
  });
  if ("error" in committed) return call.finish({ error: committed.error });
  if (!("replayed" in committed)) {
    await deps.events.notify(target.thread.id, committed.targetSeq);
    await deps.events.notify(run.threadId, committed.sourceSeq);
    await wakeRun(deps.jobs, committed.runId);
  }
  return done();
}

/**
 * Only the user's own chat with this bot in the app, in a turn the user started there or one a
 * handoff started. Never a routine, a helper or another background run, whose input nobody
 * watches, a chat reached from a messaging app, or a call.
 */
function canHandOver(ctx: RunContext, source: Chain): boolean {
  const { run, bot, thread } = ctx;
  return (
    !ctx.source.messagingChannelRun &&
    !ctx.source.voiceCall &&
    thread.botId === bot.id &&
    bot.userId === run.userId &&
    (run.trigger === "user" || run.trigger === "follow_up") &&
    (ctx.source.ownerStartedRun || source.handoffs > 0)
  );
}
