import { isDirectOwnerChatRun } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { USER_COMPUTER_SHELL_TOOL } from "./computers/host/user-computer-tools.js";
import { browserChoice } from "./dozo-browser-choice.js";
import { offerUserBrowser } from "./dozo-device-capabilities.js";
import type { RunContext } from "./runs/assembly/run-context.js";

type BrowserRun = Pick<RunContext, "bot" | "run" | "thread">;

// Remember only the destination, never a permission. A new attempt also checks its saved approval.
const chosen = new WeakMap<BrowserRun["run"], string | false>();

/** A refusal also belongs at the local gate. Only an unselected run may use the cloud. */
export function hasBrowserChoice(ctx: BrowserRun): boolean {
  return chosen.has(ctx.run);
}

/** Undefined keeps the normal route. False means a selected browser cannot be used. */
export async function chosenBrowser(
  prisma: PrismaClient,
  { bot, run, thread }: BrowserRun,
): Promise<string | false | undefined> {
  if (!bot?.userId || !thread?.id) return chosen.has(run) ? false : undefined;
  const choice = await browserChoice(prisma, {
    botId: bot.id,
    threadId: thread.id,
    userId: bot.userId,
  });
  // Another parallel tool may have pinned or lost this destination during the query.
  const previous = chosen.get(run);
  if (previous === false) return false;
  if (!choice && previous === undefined) return undefined;
  const deviceId =
    choice?.allowed &&
    choice.deviceId &&
    (!previous || previous === choice.deviceId) &&
    run.userId === bot.userId &&
    run.botId === bot.id &&
    run.threadId === thread.id &&
    thread.userId === bot.userId &&
    thread.spaceId === run.spaceId &&
    bot.spaceId === run.spaceId &&
    !thread.groupId &&
    !thread.helperBotId &&
    !thread.sideChatOfMessageId &&
    !thread.externalConversationId &&
    (!thread.memberUserId || thread.memberUserId === bot.userId) &&
    (thread.botId === bot.id ||
      (thread.memberBotId === bot.id && thread.memberUserId === bot.userId))
      ? choice.deviceId
      : false;
  chosen.set(run, deviceId);
  return deviceId;
}

/** A normal run without a paired browser needs no extra lookup. */
export async function offerRunBrowser(
  prisma: PrismaClient,
  ctx: BrowserRun,
  disabled: Set<string>,
  devices: ReadonlySet<string>,
  options: { graphical: boolean; allowed: boolean; direct: boolean },
): Promise<boolean> {
  if (!devices.size) return options.allowed;
  const selected = await chosenBrowser(prisma, ctx);
  if (selected === undefined)
    return options.graphical
      ? options.allowed
      : offerUserBrowser(disabled, ctx.bot.disabledBuiltinTools);
  disabled.add("browser_run");
  if (
    !selected ||
    !options.direct ||
    !devices.has(selected) ||
    disabled.has(USER_COMPUTER_SHELL_TOOL)
  )
    return false;
  return offerUserBrowser(disabled, ctx.bot.disabledBuiltinTools);
}

/** Entry from an owner message only. A handover during the turn revokes that trust too. */
export async function directBrowserRun(ctx: RunContext): Promise<boolean> {
  const { source, trust, run, thread } = ctx;
  return (
    source.userComputerOwner === run.userId &&
    source.ownerStartedRun &&
    trust.directOwnerChatRun === true &&
    run.trigger !== "messaging" &&
    !run.routineId &&
    isDirectOwnerChatRun(run.trigger, source.ownerStartedRun, source.nonOwnerMessagingRun) &&
    !source.messagingChannelRun &&
    !source.nonOwnerMessagingRun &&
    !source.channelId &&
    !source.senderUnverified &&
    !source.ownerComputerRoutine &&
    !source.peerMessage &&
    !source.voiceCall &&
    (!source.conversationThreadId || source.conversationThreadId === thread.id) &&
    !ctx.computer.heldForTakeover &&
    !(await trust.receivedOutsideMessage())
  );
}
