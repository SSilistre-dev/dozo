/** The admin page's list of running computers, and stopping one as the person who holds it. */

import { createRouterClient } from "@orpc/server";
import { sandboxKindCapabilities } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import { runAsSystem } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { DozoAdminScope } from "./dozo-admin-scope.js";
import { computerRoutes } from "./routes/computer.js";
import type { RouterContext } from "./routes/context.js";

const DOZO_ADMIN_COMPUTERS_LIMIT = 100;

export function dozoAdminComputerRoutes(ctx: RouterContext, scope: DozoAdminScope) {
  const { deps, prisma, admin, hosted } = scope;
  return {
    dozoAdmin: {
      computers: admin.dozoAdmin.computers.handler(() =>
        runAsSystem("list running computers for the admin page", async () => {
          const [total, rows] = await Promise.all([
            prisma.computer.count({ where: hosted }),
            prisma.computer.findMany({
              where: hosted,
              orderBy: [{ runningSince: "asc" }, { id: "asc" }],
              take: DOZO_ADMIN_COMPUTERS_LIMIT,
              select: {
                id: true,
                userId: true,
                runningSince: true,
                bots: {
                  where: { archivedAt: null },
                  orderBy: { createdAt: "asc" },
                  select: { name: true },
                },
              },
            }),
          ]);
          const owners = await prisma.user.findMany({
            where: { id: { in: [...new Set(rows.map((row) => row.userId))] } },
            select: { id: true, email: true },
          });
          const emails = new Map(owners.map((owner) => [owner.id, owner.email]));
          // The page works without the figure, so a failed read only leaves it out.
          const memory = await bestEffort(
            "read the computers' memory for the admin page",
            sandboxKindCapabilities(deps.sandbox?.describe().id).memory?.(),
          );
          return {
            total,
            ...(memory ? { memory } : {}),
            computers: rows.map((row) => ({
              id: row.id,
              email: emails.get(row.userId) ?? null,
              bots: row.bots.map((bot) => bot.name),
              runningSince: row.runningSince?.toISOString() ?? null,
            })),
          };
        }),
      ),

      /**
       * Runs the app's own Stop for one of the computer's bots, as the person who holds the
       * computer (whoever controls its screen, otherwise the bot's owner), so saving, leases and
       * metering end as they do for that person. Its refusals (busy, other bots still working)
       * reach the admin unchanged.
       */
      stopComputer: admin.dozoAdmin.stopComputer.handler(async ({ context, input }) => {
        const owner = await runAsSystem("find a computer's owner for the admin page", async () => {
          const bot = await prisma.bot.findFirst({
            // Only what the page lists: a hosted computer that is running.
            where: { computerId: input.computerId, archivedAt: null, computer: hosted },
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              userId: true,
              spaceId: true,
              computer: { select: { controlUserId: true } },
            },
          });
          if (!bot) return null;
          const holder = bot.computer?.controlUserId;
          const users = await prisma.user.findMany({
            where: { id: { in: [holder ?? bot.userId, bot.userId] } },
            select: { id: true, email: true },
          });
          const user =
            users.find((user) => user.id === holder) ??
            users.find((user) => user.id === bot.userId);
          return user && { botId: bot.id, spaceId: bot.spaceId, user };
        });
        if (!owner) throw new ClientError("NOT_FOUND", "Computer not found");
        await createRouterClient(computerRoutes(ctx), {
          context: {
            actor: {
              userId: owner.user.id,
              spaceId: owner.spaceId,
              email: owner.user.email,
              isDeploymentOwner: false,
            },
            signal: context.signal,
          },
        }).computer.stop({ botId: owner.botId });
        getLogger().info("dozo.admin.computer_stop", {
          "admin.id": context.actor.userId,
          "computer.id": input.computerId,
        });
        return { ok: true as const };
      }),
    },
  };
}
