import { resolveActionApprovalForTools } from "@rakazo/core";
import type { RunContext } from "./runs/assembly/run-context.js";

/**
 * Whether the rules this run reads are the bot owner's. A run reads its own user's rules, so only
 * in a run that acts for the bot's owner did the owner make them; a member's or guest's rule grants
 * nothing the owner has to approve.
 */
export function ownerRulesCount(ctx: Pick<RunContext, "run" | "bot">): boolean {
  return ctx.run.userId === ctx.bot.userId;
}

/**
 * Whether the bot's owner set this tool to Allow. That counts as their approval for a call the gate
 * would otherwise hold because someone else could have asked for it.
 */
export async function ownerAllowsTool(
  ctx: Pick<RunContext, "run" | "bot" | "trust">,
  name: string,
): Promise<boolean> {
  if (!ownerRulesCount(ctx)) return false;
  const rules = await ctx.trust.loadApprovalRules();
  return resolveActionApprovalForTools({ tools: [{ name }], rules }).source === "always_allow";
}
