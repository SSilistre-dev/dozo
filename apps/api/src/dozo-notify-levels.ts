import {
  readBotNeededOnly,
  readDeviceLevel,
  writeBotNeededOnly,
  writeDeviceLevel,
} from "@rakazo/adapters";
import { assertCanChangeBot } from "@rakazo/db";
import type { RouterContext } from "./routes/context.js";

/**
 * How much a bot and the caller's phone notify. A bot's narrowing is read by anyone who
 * can open the bot and set by who may edit it, as its upstream switch is, and a change signals
 * the bot's Space. A phone's level belongs to the signed-in account, keyed by the token the phone
 * sends.
 */
export function dozoNotifyLevelRoutes(ctx: RouterContext) {
  const { deps, authed, repos } = ctx;
  return {
    dozoNotifyLevels: {
      bot: {
        get: authed.dozoNotifyLevels.bot.get.handler(async ({ context, input }) => {
          const bot = await repos.getBot(context.actor, input.botId);
          return { neededOnly: await readBotNeededOnly(deps.prisma, bot.id) };
        }),
        set: authed.dozoNotifyLevels.bot.set.handler(async ({ context, input }) => {
          const bot = await repos.getBot(context.actor, input.botId);
          await assertCanChangeBot(deps.prisma, context.actor, bot);
          await writeBotNeededOnly(deps.prisma, bot.id, input.neededOnly);
          void deps.events?.publishRosterChange?.({ spaceIds: [context.actor.spaceId] });
          return { neededOnly: input.neededOnly };
        }),
      },
      device: {
        get: authed.dozoNotifyLevels.device.get.handler(async ({ context, input }) => ({
          level: await readDeviceLevel(deps.prisma, context.actor.userId, input.token),
        })),
        set: authed.dozoNotifyLevels.device.set.handler(async ({ context, input }) => {
          await writeDeviceLevel(deps.prisma, context.actor.userId, input.token, input.level);
          return { level: input.level };
        }),
      },
    },
  };
}
