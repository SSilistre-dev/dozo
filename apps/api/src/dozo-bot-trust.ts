import type { Actor, DozoBotTrustLevel } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { organizationPolicyForSpace, readDozoBotTrust, writeDozoBotTrust } from "@rakazo/db";
import type { RouterContext } from "./routes/context.js";

/**
 * A bot's trust level. Every member who can open the bot reads the level that applies to their
 * own runs of it; only its owner changes it. A save signals the Space, since always asking reaches
 * every member's runs.
 */
export function dozoBotTrustRoutes(ctx: RouterContext) {
  const { deps, authed, repos } = ctx;

  async function state(actor: Actor, botId: string) {
    const bot = await repos.getBot(actor, botId);
    const { allowNeverAsk } = await organizationPolicyForSpace(deps.prisma, actor.spaceId);
    return { bot, canChange: bot.userId === actor.userId, canTrust: allowNeverAsk };
  }

  return {
    dozoBotTrust: {
      get: authed.dozoBotTrust.get.handler(async ({ context, input }) => {
        const { bot, canChange, canTrust } = await state(context.actor, input.botId);
        const level = await readDozoBotTrust(deps.prisma, {
          botId: bot.id,
          userId: context.actor.userId,
        });
        return { level, canChange, canTrust };
      }),
      set: authed.dozoBotTrust.set.handler(async ({ context, input }) => {
        const { bot, canChange, canTrust } = await state(context.actor, input.botId);
        if (!canChange) throw new ClientError("FORBIDDEN", "Only the bot's owner can change this");
        const level: DozoBotTrustLevel = input.level;
        await writeDozoBotTrust(
          deps.prisma,
          { botId: bot.id, spaceId: context.actor.spaceId, userId: context.actor.userId },
          level,
        );
        void deps.events?.publishRosterChange?.({ spaceIds: [context.actor.spaceId] });
        return { level, canChange, canTrust };
      }),
    },
  };
}
