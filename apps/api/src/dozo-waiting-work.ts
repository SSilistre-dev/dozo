import { countUnreadInboxChats, dozoWaitingApprovals } from "@rakazo/db";
import type { RouterContext } from "./routes/context.js";

/** What waits for the caller across their Spaces, for the phone's widget and quick actions. */
export function dozoWaitingWorkRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    dozoWaitingWork: {
      summary: authed.dozoWaitingWork.summary.handler(async ({ context }) => {
        const [approvals, unreadChats] = await Promise.all([
          dozoWaitingApprovals(deps.prisma, context.actor),
          countUnreadInboxChats(deps.prisma, context.actor),
        ]);
        return { approvals, unreadChats };
      }),
    },
  };
}
