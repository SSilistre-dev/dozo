import { JsonColumnMismatchError, readJsonColumn } from "@rakazo/db";
import { z } from "zod";
import { runCameByToken } from "./dozo-token-run.js";
import type { Route } from "./dozo-user-browser-gate.js";
import {
  APPROVED_DEVICE,
  APPROVED_SITE,
  browserVerb,
  forgetConsents,
  recordConsent,
  userBrowserAsk,
} from "./dozo-user-browser-gate.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

const CHANGED =
  "The browser on the user's computer was not part of this call's approval. Try again.";
export const MOVED = "The browser shows another site than the one the user approved. Ask again.";
const TOKEN_RUN = "The browser on the user's computer is not used for a message sent with a token.";

const SCRIPT =
  "Scripts do not run in the browser on the user's computer. Use browser_navigate, browser_snapshot and browser_act.";

/**
 * Why a call to the user's browser may not run, after it records what its approval allowed; or
 * nothing. Only a call this browser's approval saw runs: one that reached the user's computer
 * after its approval went the other way is refused, not run without a card. A call that asked
 * runs only on the site its card named (kept with its effect), and only on that computer.
 */
export async function refusal(ctx: RunContext, call: ToolCall, route: Route) {
  if (call.name === "browser_run") return call.finish({ error: SCRIPT });
  if (await runCameByToken(ctx)) return call.finish({ error: TOKEN_RUN });
  const asked = userBrowserAsk(call.args);
  if (!asked || asked.verb !== browserVerb(call.name) || ctx.tools.disabled.has(call.name))
    return call.finish({ error: CHANGED });
  if (asked.deviceId !== route.deviceId)
    return call.finish({
      error: "The user's computer changed since this was approved. Try again.",
    });
  const device = route.chosen ? route.deviceId : undefined;
  if (call.args[APPROVED_DEVICE] !== device) return call.finish({ error: CHANGED });
  if (
    asked.browser ||
    asked.newSite ||
    (route.chosen && (call.nextApprovedTool || call.applied?.duplicate))
  ) {
    const approved = await approvedSite(ctx, call, device);
    if (approved !== asked.site) return call.finish({ error: MOVED });
  }
  // The call passed its approval: what it asked is now allowed for this bot, on this computer,
  // in this thread.
  const key = { botId: ctx.bot.id, deviceId: route.deviceId, threadId: ctx.thread.id };
  // A new sign-in may change accounts on that computer.
  const signingIn = route.chosen && asked.verb === "signin";
  if (signingIn) await forgetConsents(ctx.deps.prisma, key.botId, key.deviceId);
  if (asked.browser || signingIn) await recordConsent(ctx.deps.prisma, key, "");
  if (asked.newSite && asked.site)
    await recordConsent(ctx.deps.prisma, key, `${asked.verb}:${asked.site}`);
  return undefined;
}

/** The site the card of this call named, as its effect keeps it; undefined when it has none. */
async function approvedSite(
  ctx: RunContext,
  call: ToolCall,
  device: string | undefined,
): Promise<string | undefined> {
  const effect =
    call.applied?.effect ??
    (await ctx.deps.prisma.externalEffect.findUnique({
      where: { idempotencyKey: call.effectKey },
      select: { id: true, request: true },
    }));
  if (!effect) return undefined;
  try {
    const request = readJsonColumn(
      z.object({ [APPROVED_SITE]: z.string(), [APPROVED_DEVICE]: z.string().optional() }),
      effect.request,
      { table: "external_effects", column: "request", id: effect.id },
      "reject",
    );
    return request[APPROVED_DEVICE] === device ? request[APPROVED_SITE] : undefined;
  } catch (error) {
    // An effect from before the site was kept names none: it does not approve a site.
    if (error instanceof JsonColumnMismatchError) return undefined;
    throw error;
  }
}
