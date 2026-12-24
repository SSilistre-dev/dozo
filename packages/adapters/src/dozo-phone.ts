import { deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { uncertainEffectResult } from "./approvals/approval-effect.js";
import {
  USER_DEVICE_OFFLINE_MESSAGE,
  UserDeviceOfflineError,
} from "./computers/host/user-device-gateway.js";
import { consents, readsInRun } from "./dozo-phone-approval.js";
import type { PhoneTool } from "./dozo-phone-plan.js";
import {
  CHANGED,
  OFFLINE,
  PHONE_ANSWER_MS,
  TIMEOUT,
  TOKEN_RUN,
  unsure,
  unsureResult,
} from "./dozo-phone-plan.js";
import { phoneRoute } from "./dozo-phone-route.js";
import { PHONE_TOOLS, planCall } from "./dozo-phone-tools.js";
import { runCameByToken } from "./dozo-token-run.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

/**
 * The user's own phone: its calendar (phone_calendar_read), one person in its contacts
 * (phone_contacts_search), where it is, once (phone_location) and its reminders
 * (phone_reminders_read); and one new event (phone_calendar_create) or reminder
 * (phone_reminder_create) added to it, never one changed or deleted. The phone pairs and connects
 * as a user device (dozo-user-device-gateway.ts) and declares each capability only while its
 * switch is on and the system allows it. Only the person's own chat runs reach it
 * (`userComputerOwner`), never a run a token's message reached. A bot's first read of each kind
 * since its switch was turned on asks, in every approval mode, and every location read and every
 * write asks; calls run one at a time. The effect keeps no content, the turn is kept out of
 * memory, and later turns replay no output (`keptToolCalls` in @rakazo/core).
 */

export { phoneCard, phoneGate, runReadPhone } from "./dozo-phone-approval.js";
export {
  PHONE_ANSWER_MS,
  PHONE_CONTACTS_NOTE,
  PHONE_LOCATION_NOTE,
  PHONE_READ_NOTE,
  PHONE_REMINDERS_NOTE,
  PHONE_WRITES_PER_RUN,
} from "./dozo-phone-plan.js";
export {
  offerPhoneTools,
  onlyOwnerReads,
  phoneRoute,
  phoneToolsOffered,
} from "./dozo-phone-route.js";
export { isPhoneTool, phoneInput } from "./dozo-phone-tools.js";

/**
 * A call that read nothing. One its approval allowed keeps its result; any other is recorded as
 * refused, so it never counts as the owner's consent.
 */
async function refuse(ctx: RunContext, call: ToolCall, error: string, code: string) {
  if (consents.has(call.args)) return call.finish({ error });
  if (call.applied)
    await ctx.deps.prisma.externalEffect.updateMany({
      where: { id: call.applied.effect.id, status: { in: ["intended", "executing"] } },
      data: { status: "denied", result: { refused: code } },
    });
  return { error };
}

/** Why the phone did not read, as the model is told; the kind alone is logged. */
function failure(
  tool: PhoneTool,
  error: unknown,
  deadline: AbortSignal,
): { kind: string; error: string; unsure?: true } {
  if (deadline.aborted)
    return tool.write
      ? { kind: "timeout", error: unsure("did not answer in time"), unsure: true }
      : { kind: "timeout", error: TIMEOUT };
  const text = error instanceof Error ? error.message : "";
  // Another process holding no socket for it says so in words. A write that already went out may
  // have been made before the link dropped: only a call that never left (no route, `phoneRead`) is
  // known to have written nothing.
  if (error instanceof UserDeviceOfflineError || text === USER_DEVICE_OFFLINE_MESSAGE)
    return tool.write
      ? { kind: "offline", error: unsure("lost its connection"), unsure: true }
      : { kind: "offline", error: OFFLINE };
  const { capability, setting, cannot } = tool;
  if (text === `${capability}-off` || text === `${capability}-permission`)
    return {
      kind: text,
      error: `${setting} is off on the user's phone. Ask them to turn on ${setting} in the app's Phone settings.`,
    };
  const extra = tool.errors?.[text];
  if (extra) return { kind: text, error: extra };
  if (text === `${capability}-unavailable`) return { kind: text, error: cannot };
  // An answer of no code the phone knows (a dropped socket included) says nothing of a write.
  return tool.write
    ? { kind: "other", error: unsure("failed in a way that is not known"), unsure: true }
    : { kind: "other", error: cannot };
}

/**
 * Every phone tool: what the call asks for, from the owner's phone, re-checked and cut here. The
 * model gets it; the effect keeps only a count or that it read or wrote, so a replay never shows
 * it.
 */
export async function phoneRead(ctx: RunContext, call: ToolCall) {
  const tool = PHONE_TOOLS[call.name]!;
  if (await runCameByToken(ctx)) return refuse(ctx, call, TOKEN_RUN, "token");
  const plan = planCall(tool, call.args, ctx.secrets);
  if ("error" in plan) return refuse(ctx, call, plan.error, "input");
  if (tool.perRun && (await readsInRun(ctx, call.name, tool, call.applied?.effect.id)))
    return refuse(ctx, call, tool.perRun.refusal, "limit");
  const route = await phoneRoute(ctx, tool.capability);
  if (!route) return refuse(ctx, call, OFFLINE, "offline");
  if (consents.get(call.args)?.deviceId !== route.deviceId)
    return refuse(ctx, call, CHANGED, "changed");
  const { signal } = ctx.context;
  const deadline = deadlineSignal(PHONE_ANSWER_MS, signal);
  const sentAt = Date.now();
  let answer: unknown;
  try {
    for await (const value of route.devices.request<unknown>(
      route.owner,
      { ...plan.request, botId: ctx.bot.id, runId: ctx.runId },
      deadline,
      route.deviceId,
    ))
      answer = value;
  } catch (error) {
    if (signal.aborted) throw error;
    const failed = failure(tool, error, deadline);
    getLogger().warn(tool.failed, { kind: failed.kind });
    return call.finish(failed.unsure ? unsureResult(failed.error) : { error: failed.error });
  }
  const read = plan.read(answer, Date.now() - sentAt);
  if (!read) {
    getLogger().warn(tool.failed, { kind: "invalid" });
    return call.finish(
      tool.write
        ? unsureResult(unsure("gave an answer that cannot be read"))
        : { error: tool.cannot },
    );
  }
  if ("error" in read) {
    getLogger().warn(tool.failed, { kind: "stale" });
    return call.finish({ error: read.error });
  }
  if (!(await call.persistEffectResult(read.kept)))
    return uncertainEffectResult(call.name, call.args);
  return read.value;
}
