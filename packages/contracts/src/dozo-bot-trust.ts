import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";

/**
 * How a bot's tool calls are approved. `default` asks for risky actions as the member's own
 * approval mode says (today's behaviour). `always_ask` asks every member before anything that
 * changes something, over Auto review, Never ask and every allow rule. `trusted` runs the bot
 * owner's own calls without asking, except what a block rule or the Space's policy refuses.
 */
export const DOZO_BOT_TRUST_LEVELS = ["default", "always_ask", "trusted"] as const;
export type DozoBotTrustLevel = (typeof DOZO_BOT_TRUST_LEVELS)[number];

/**
 * `level` is what applies to the caller's own runs of the bot, so another member sees `default`
 * where the owner trusts it. `canChange` is true for the bot's owner only. `canTrust` is false while
 * the organization has Never ask off, and missing from an older server.
 */
const DozoBotTrustSchema = /* @__PURE__ */ (() =>
  z.object({
    level: z.enum(DOZO_BOT_TRUST_LEVELS),
    canChange: z.boolean(),
    canTrust: z.boolean().optional(),
  }))();

export const dozoBotTrustContract = /* @__PURE__ */ (() => ({
  get: oc.input(z.object({ botId: Id })).output(DozoBotTrustSchema),
  /** Refused for anyone but the bot's owner. */
  set: oc
    .input(z.object({ botId: Id, level: z.enum(DOZO_BOT_TRUST_LEVELS) }))
    .output(DozoBotTrustSchema),
}))();
