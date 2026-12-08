import { listQueuedMessages } from "@rakazo/db";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

/**
 * read_queue: what the run's person queued in this chat, in order. Never in a connected chat's
 * run, where others read the replies.
 */
export async function readQueue(ctx: RunContext, call: ToolCall) {
  if (ctx.source.messagingChannelRun)
    return call.finish({ error: "The queue can be read only in the app's chat." });
  const queued = await listQueuedMessages(ctx.deps.prisma, {
    threadId: ctx.run.threadId,
    botId: ctx.bot.id,
    userId: ctx.run.userId,
  });
  return call.finish({ queued: queued.map((message) => message.text) });
}
