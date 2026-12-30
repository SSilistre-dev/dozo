import type { ApprovalMode, DozoBotTrustLevel, MessageBlock } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { organizationPolicyForSpace, readDozoBotTrust } from "@rakazo/db";
import { CHAT_ALLOW } from "./dozo-chat-allow.js";
import type { RunContext } from "./runs/assembly/run-context.js";

/**
 * A bot's trust level in its runs (packages/db/src/dozo-bot-trust.ts), applied where the run loads
 * its approval preference and rules (anchored rules in run-trust.ts), so every gate reads it there.
 */

type Preference = { enabled: boolean; skipApprovals: boolean; awayMode?: ApprovalMode | null };

/** Preferences that stand for a bot that always asks, told apart by identity. */
const alwaysAsking = new WeakSet<Preference>();

/**
 * The level for one member's runs of the bot, read once per run. Trusted counts only in a run of
 * the owner's own words (`ownerWords`): a webhook, a channel, another bot or a ticket keeps the
 * owner's own mode. So does an organization that turned off Never ask, read each time, as it can
 * change while the run works.
 */
export function dozoBotTrustLoader(
  db: Pick<PrismaClient, "$queryRaw" | "space">,
  key: { botId: string; userId: string; spaceId: string; ownerWords: boolean },
): () => Promise<DozoBotTrustLevel> {
  let level: Promise<DozoBotTrustLevel> | undefined;
  return async () => {
    level ??= readDozoBotTrust(db, key);
    const read = await level;
    if (read !== "trusted") return read;
    return key.ownerWords && (await organizationPolicyForSpace(db, key.spaceId)).allowNeverAsk
      ? read
      : "default";
  };
}

/**
 * The member's approval preference as the bot's level makes it: Ask when it always asks, so no
 * approval model passes a call and Never ask does not either; Never ask when its owner trusts it,
 * which keeps every hold Never ask keeps.
 */
export function dozoBotTrustPreference(
  level: DozoBotTrustLevel,
  preference: Preference,
): Preference {
  if (level === "trusted") return { ...preference, enabled: false, skipApprovals: true };
  if (level !== "always_ask") return preference;
  const ask: Preference = { enabled: false, skipApprovals: false, awayMode: "ask" };
  alwaysAsking.add(ask);
  return ask;
}

/** A bot that always asks reads no allow rule, saved or for a chat; block and ask rules stay. */
export function dozoBotTrustRules(
  level: DozoBotTrustLevel,
  rules: ActionApprovalRule[],
): ActionApprovalRule[] {
  return level === "always_ask" ? rules.filter((rule) => rule.effect !== "always_allow") : rules;
}

/** Whether the run's bot always asks: then no command allow rule or run allow passes a call. */
export async function dozoBotAlwaysAsks(ctx: Pick<RunContext, "trust">): Promise<boolean> {
  return alwaysAsking.has(await ctx.trust.loadAutoReviewPreference());
}

/** What the gate adds to a card's options (an anchored rule in run-tool-gate.ts). */
type DozoBotTrustCard = { dozoAlwaysAsk?: boolean };

/**
 * A card for a bot that always asks offers no answer that lasts beyond the call: no Always allow
 * (for a tool, a site or a command) and no Allow in this chat. Any other card is as built.
 */
export function dozoBotTrustAsk(block: MessageBlock, card?: object): MessageBlock {
  if (!(card as DozoBotTrustCard | undefined)?.dozoAlwaysAsk) return block;
  if (block.kind !== "ask" || !block.actions) return block;
  return {
    ...block,
    actions: block.actions.filter((action) => action.id !== "always" && action.id !== CHAT_ALLOW),
  };
}
