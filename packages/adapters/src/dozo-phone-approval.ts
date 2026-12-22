/** Asking the owner before a phone call: the approval, its card and the consent it leaves. */

import type { MessageBlock } from "@rakazo/contracts";
import { redactSecrets } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { PHONE_TOOL_NAMES, PHONE_WRITE_TOOL_NAMES } from "./dozo-phone.tool-definition.js";
import type { PhoneTool } from "./dozo-phone-plan.js";
import { PHONE_WRITE_TAINTED_LINE, PHONE_WRITE_UNSURE_LINE } from "./dozo-phone-plan.js";
import type { PhoneRoute } from "./dozo-phone-route.js";
import { onlyOwnerReads, phoneDevices, phoneRoute } from "./dozo-phone-route.js";
import { PHONE_TOOLS, planCall } from "./dozo-phone-tools.js";
import { runCameByToken } from "./dozo-token-run.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { isRunTainted, markReadOutsideContent } from "./runs/assembly/run-context.js";

/** Runs whose gate saw a phone call in this process. */
const phoneRuns = new WeakSet<object>();

/** A call's approval as its handler checks it: the phone it saw, consented to. */
export const consents = new WeakMap<Record<string, unknown>, { deviceId: string }>();

/** Writes whose card asks after the run read outside content, by their arguments. */
const askedTainted = new WeakSet<Record<string, unknown>>();
/** Writes whose card asks after a write of the run that may have been made, by their arguments. */
const askedUnsure = new WeakSet<Record<string, unknown>>();

/** Whether a write of this run is of unknown outcome: left uncertain, or finished as unsure. */
async function earlierWriteUnsure(ctx: RunContext): Promise<boolean> {
  const found = await ctx.deps.prisma.externalEffect.findFirst({
    where: {
      runId: ctx.runId,
      kind: { in: [...PHONE_WRITE_TOOL_NAMES] },
      OR: [{ status: "uncertain" }, { result: { path: ["uncertain"], equals: true } }],
    },
    select: { id: true },
  });
  return found !== null;
}

/**
 * Whether this run made as many calls of this tool (or its kinds) as one run may. `own` is the
 * effect of the call asking, which is no earlier call.
 */
export async function readsInRun(
  ctx: RunContext,
  name: string,
  tool: PhoneTool,
  own?: string,
): Promise<boolean> {
  if (!tool.perRun) return false;
  const { kinds } = tool.perRun;
  const reads = await ctx.deps.prisma.externalEffect.count({
    where: {
      runId: ctx.runId,
      kind: kinds ? { in: [...kinds] } : name,
      ...(own ? { id: { not: own } } : {}),
      // A write still running, or one whose outcome is not known, may have made its item.
      status: { in: tool.write ? ["completed", "executing", "uncertain"] : ["completed"] },
    },
  });
  return reads >= tool.perRun.reads;
}

/**
 * The owner's consent to this call: a completed effect of this tool in a run of this bot and
 * person, made since this kind was last turned on on this pairing, or the card the owner just
 * allowed for this very call (its own arguments: a call beside it rides on no other's card). An
 * effect a crash left executing or uncertain is neither: it may come from a call that never asked.
 * With `cardOnly`, only the card.
 */
function consentTo(
  ctx: RunContext,
  name: string,
  route: PhoneRoute,
  args: Record<string, unknown>,
  cardOnly: boolean,
) {
  return ctx.deps.prisma.externalEffect.findFirst({
    where: {
      spaceId: ctx.run.spaceId,
      kind: name,
      createdAt: { gte: route.onSince },
      run: { userId: route.owner, botId: ctx.bot.id },
      OR: [
        ...(cardOnly ? [] : [{ status: "completed" }]),
        {
          status: "approved",
          runId: ctx.runId,
          request: { equals: args as Prisma.InputJsonValue },
        },
      ],
    },
    select: { id: true, status: true },
  });
}

/**
 * The approval of a phone call, in every approval mode (Never ask included). A block or a run a
 * token's message reached refuses it, as does a run that is not the person's own. A bot reads the
 * phone once its owner allowed this kind of read (`consentTo`); a location read, a write (whose
 * card says so when outside content came first) and any read once outside content entered the
 * run, needs its own card. Otherwise it asks. An allowed read is
 * outside content from that moment, before its answer: calls of one turn decided at the same time
 * get one read on an earlier consent between them, and the others ask. A call that cannot read
 * anything (no phone with that capability, arguments it cannot read, a run past the tool's limit)
 * goes on to its handler, which says why without reading.
 */
export async function phoneGate(
  ctx: RunContext,
  blocked: boolean,
  name: string,
  args: Record<string, unknown>,
): Promise<"deny" | "allow" | "ask"> {
  phoneRuns.add(ctx);
  const tool = PHONE_TOOLS[name]!;
  const owner = ctx.source.userComputerOwner;
  if (blocked || !owner || (await runCameByToken(ctx))) return "deny";
  if (!(await onlyOwnerReads(ctx.deps.prisma, ctx.thread, owner))) return "deny";
  const route = await phoneRoute(ctx, tool.capability);
  const plan = planCall(tool, args, ctx.secrets);
  if (!route || "error" in plan || (await readsInRun(ctx, name, tool))) return "allow";
  const tainted = await isRunTainted(ctx);
  let consent = await consentTo(ctx, name, route, args, Boolean(plan.everyCallAsks) || tainted);
  // Another call of this turn was allowed while this one was looking: only its own card now.
  if (consent?.status === "completed" && ctx.state.tainted)
    consent = await consentTo(ctx, name, route, args, true);
  if (!consent) {
    if (tool.write && tainted) askedTainted.add(args);
    if (tool.write && (await earlierWriteUnsure(ctx))) askedUnsure.add(args);
    return "ask";
  }
  await markReadOutsideContent(ctx);
  consents.set(args, { deviceId: route.deviceId });
  return "allow";
}

/**
 * The card of a phone call: what it reads or writes, and the details of this call; a write's, the
 * whole item, after a fixed line when the run read outside content before it asked.
 */
export function phoneCard(
  effectId: string,
  name: string,
  args: Record<string, unknown>,
  secrets: readonly string[],
): MessageBlock {
  const tool = PHONE_TOOLS[name]!;
  const plan = tool.plan(args);
  const card = "error" in plan ? { text: tool.ask } : plan.card;
  const shown = card.detail ? redactSecrets(card.detail, [...secrets]) : "";
  const lines = [
    ...(askedTainted.has(args) ? [PHONE_WRITE_TAINTED_LINE] : []),
    ...(askedUnsure.has(args) ? [PHONE_WRITE_UNSURE_LINE] : []),
  ];
  const detail = shown ? [...lines, shown].join("\n") : shown;
  return {
    kind: "ask",
    approvalEffectId: effectId,
    text: card.text,
    ...(detail
      ? { detail, ...(card.detailFormat ? { detailFormat: card.detailFormat } : {}) }
      : {}),
    status: "pending",
    actions: [
      { id: "allow", label: "Allow" },
      { id: "deny", label: "Deny" },
    ],
  };
}

/**
 * Whether this run read the phone (or asked to): its turn is then not kept in conversation memory.
 * Known in this process once the run's gate saw a phone call; an earlier attempt's call is looked
 * up only for a run that could reach a phone at all, so no other run does any work for it. A run
 * told where the person's Mac is counts too: that tool leaves the run untainted, so nothing else
 * keeps the place it names out of memory. Their Mac's other reads taint the run (dozo-read-outside.ts).
 */
export async function runReadPhone(
  ctx: Pick<RunContext, "deps" | "runId" | "source" | "state">,
): Promise<boolean> {
  if (phoneRuns.has(ctx) || ctx.state.locationSecrets?.length) return true;
  if (!ctx.source.userComputerOwner || !phoneDevices(ctx.deps.userDevices)) return false;
  const effect = await ctx.deps.prisma.externalEffect.findFirst({
    where: { runId: ctx.runId, kind: { in: [...PHONE_TOOL_NAMES] } },
    select: { id: true },
  });
  return effect !== null;
}
