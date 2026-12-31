import {
  banKeys,
  bannedEntries,
  deleteAccountAsOperator,
  revokeAccountWideGrants,
} from "@rakazo/auth";
import type { DozoAdminUsersSort } from "@rakazo/contracts";
import { ClientError, keysetPage, keysetTake } from "@rakazo/core";
import {
  readSiteSettings,
  recordAuditEvent,
  recordSecurityEvent,
  runAsSystem,
  signupsOpenFrom,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { isAdmin } from "./auth/admins.js";
import { revokeUserDevices } from "./auth/user-devices.js";
import { dozoAdminAccessRoutes } from "./dozo-admin-access.js";
import { readAccount } from "./dozo-admin-account.js";
import { dozoAdminBanRoutes } from "./dozo-admin-bans.js";
import { dozoAdminBillingRoutes } from "./dozo-admin-billing.js";
import { dozoAdminComputerRoutes } from "./dozo-admin-computers.js";
import { dozoAdminFunnelRoutes } from "./dozo-admin-funnel.js";
import { dozoAdminGrantRoutes } from "./dozo-admin-grant.js";
import { onTier, plansOf } from "./dozo-admin-members.js";
import { dozoAdminPlansRoutes } from "./dozo-admin-plans.js";
import type { DozoAdminWiring } from "./dozo-admin-scope.js";
import { dozoAdminScope } from "./dozo-admin-scope.js";
import { dozoEventsRoutes } from "./dozo-events.js";
import { dozoTeachRoutes } from "./dozo-teach.js";
import { dozoUsageRoutes } from "./dozo-usage.js";
import type { RouterContext } from "./routes/context.js";
import { spendingLimitRoutes as upstreamSpendingLimitRoutes } from "./routes/spending-limit.js";

export type { DozoAdminWiring } from "./dozo-admin-scope.js";

export const DOZO_ADMIN_USERS_PAGE = 50;
/** The list's orders; the id breaks ties so the cursor is stable. */
const USERS_ORDER = {
  newest: [{ createdAt: "desc" }, { id: "desc" }],
  oldest: [{ createdAt: "asc" }, { id: "asc" }],
  email: [{ email: "asc" }, { id: "asc" }],
} as const satisfies Record<DozoAdminUsersSort, object[]>;

/** Spread into the router's dependencies where the server builds them. */
export function dozoAdminWiring(wiring: DozoAdminWiring): { dozoAdmin: DozoAdminWiring } {
  return { dozoAdmin: wiring };
}

/**
 * The hosted deployment's admin page. Every procedure is refused unless the caller's verified
 * email is in RAKAZO_ADMIN_EMAILS, before anything is read. The reads cross tenants, so they run
 * as named system work and return only what the page lists: nothing an account holds.
 */
export function dozoAdminRoutes(ctx: RouterContext) {
  const scope = dozoAdminScope(ctx);
  const { deps, prisma, wiring, admin } = scope;
  const { accounts, hosted, requireWiring, suspend, findAccount } = scope;

  return {
    dozoAdmin: {
      users: admin.dozoAdmin.users.handler(({ input }) =>
        runAsSystem("list accounts for the admin page", async () => {
          const now = new Date();
          const query = input.query?.trim();
          const where = {
            ...accounts,
            ...(query ? { email: { contains: query, mode: "insensitive" as const } } : {}),
            ...(input.status
              ? { deactivatedAt: input.status === "suspended" ? { not: null } : null }
              : {}),
            // Its own conditions, so none of them replaces one of the account filter's.
            ...(input.plan ? { AND: [onTier(input.plan, now)] } : {}),
          };
          const filtered = Boolean(query || input.status || input.plan);
          const [rows, matching] = await Promise.all([
            prisma.user.findMany({
              where,
              orderBy: USERS_ORDER[input.sort ?? "newest"],
              take: keysetTake(DOZO_ADMIN_USERS_PAGE),
              // The cursor is the first row of the page it asks for.
              ...(input.cursor ? { cursor: { id: input.cursor } } : {}),
              select: { id: true, email: true, name: true, createdAt: true, deactivatedAt: true },
            }),
            // Unfiltered, what matches is every account, which is counted below anyway.
            filtered ? prisma.user.count({ where }) : null,
          ]);
          const { items: page } = keysetPage(rows, DOZO_ADMIN_USERS_PAGE);
          const mine = { userId: { in: page.map((user) => user.id) } };
          const [site, banned, total, sessions, bots, computers, planOf] = await Promise.all([
            readSiteSettings(prisma),
            bannedEntries(
              prisma,
              page.map((user) => user.email),
            ),
            prisma.user.count({ where: accounts }),
            prisma.session.groupBy({ by: ["userId"], where: mine, _max: { updatedAt: true } }),
            prisma.bot.groupBy({
              by: ["userId"],
              where: { ...mine, archivedAt: null },
              _count: { _all: true },
            }),
            prisma.computer.groupBy({
              by: ["userId"],
              where: { ...mine, ...hosted },
              _count: { _all: true },
            }),
            plansOf(
              prisma,
              page.map((user) => user.id),
              now,
            ),
          ]);
          const lastSeen = new Map(sessions.map((row) => [row.userId, row._max.updatedAt]));
          const botCount = new Map(bots.map((row) => [row.userId, row._count._all]));
          const computerCount = new Map(computers.map((row) => [row.userId, row._count._all]));
          return {
            signupsOpen: signupsOpenFrom(site, wiring?.signupsEnabled),
            total,
            matching: matching ?? total,
            users: page.map((user) => ({
              id: user.id,
              email: user.email,
              name: user.name,
              createdAt: user.createdAt.toISOString(),
              lastSeenAt: lastSeen.get(user.id)?.toISOString() ?? null,
              bots: botCount.get(user.id) ?? 0,
              runningComputers: computerCount.get(user.id) ?? 0,
              suspended: Boolean(user.deactivatedAt),
              plan: planOf(user.id),
              banned: banKeys(user.email).some((key) => banned.has(key)),
            })),
            nextCursor: rows[DOZO_ADMIN_USERS_PAGE]?.id ?? null,
          };
        }),
      ),

      user: admin.dozoAdmin.user.handler(async ({ input }) => {
        const account = await runAsSystem("read an account for the admin page", () =>
          readAccount(prisma, accounts, input.userId, new Date()),
        );
        return { ...account, admin: await isAdmin(deps, input.userId) };
      }),

      /** Only the display name: the address is how the account signs in, so it stays. */
      rename: admin.dozoAdmin.rename.handler(async ({ context, input }) => {
        await findAccount(input.userId);
        await runAsSystem("rename an account from the admin page", () =>
          prisma.user.update({ where: { id: input.userId }, data: { name: input.name } }),
        );
        // In the account's own audit log, as a granted plan is: the admin only as an opaque id.
        await recordAuditEvent({
          action: "user.renamed",
          actor: { type: "system", label: "Operator" },
          userId: input.userId,
          target: { type: "user", id: input.userId },
          metadata: { adminId: context.actor.userId },
        });
        getLogger().info("dozo.admin.account_rename", {
          "admin.id": context.actor.userId,
          "user.id": input.userId,
        });
        return { name: input.name };
      }),

      /**
       * Signs the account out everywhere, as deactivating it does, but leaves it able to sign in
       * again: its sessions, paired computers, notification sign-ups, pending chat-app link codes,
       * installed page apps, MCP grants and links to its bots' screens end. Every step is tried even when one
       * fails, the event is recorded either way, and the failures are reported together; running it
       * again is safe.
       * An admin may sign out of their own sessions, never another admin's.
       */
      endSessions: admin.dozoAdmin.endSessions.handler(async ({ context, input }) => {
        const { devices } = requireWiring();
        if (input.userId !== context.actor.userId && (await isAdmin(deps, input.userId)))
          throw new ClientError("BAD_REQUEST", "Another admin's sessions cannot be ended");
        await findAccount(input.userId);
        const { userId } = input;
        const steps: Array<() => Promise<unknown>> = [
          () => prisma.session.deleteMany({ where: { userId } }),
          () => revokeUserDevices(devices, userId),
          () => deps.pushTokens.remove(userId),
          () => prisma.desktopPushDevice.deleteMany({ where: { userId } }),
          () => prisma.callPushDevice.deleteMany({ where: { userId } }),
          () => prisma.messagingLinkCode.deleteMany({ where: { userId } }),
          () => revokeAccountWideGrants(prisma, userId),
          () =>
            prisma.bot.updateMany({
              where: { userId },
              data: { screenGeneration: { increment: 1 } },
            }),
        ];
        const failures: unknown[] = [];
        await runAsSystem("end an account's sessions from the admin page", async () => {
          for (const step of steps)
            await (async () => step())().catch((error: unknown) => failures.push(error));
        });
        await recordSecurityEvent({
          type: "auth.session.revoked",
          userId,
          metadata: { by: "operator", admin: context.actor.userId, complete: !failures.length },
        });
        getLogger().info("dozo.admin.sessions_end", {
          "admin.id": context.actor.userId,
          "user.id": userId,
          failures: failures.length,
        });
        if (failures.length)
          throw new AggregateError(failures, "Could not end every sign-in of the account");
        return { ok: true as const };
      }),

      /**
       * Suspending is upstream's account deactivation: sign-in is refused, open sessions and
       * paired devices end, running work is cancelled and no new run starts. The account also
       * leaves other people's Spaces, which reactivating does not undo.
       */
      setSuspended: admin.dozoAdmin.setSuspended.handler(async ({ context, input }) => {
        // The caller is one, so this also keeps an admin from suspending their own account.
        if (input.suspended && (await isAdmin(deps, input.userId)))
          throw new ClientError("BAD_REQUEST", "An admin account cannot be suspended");
        requireWiring();
        await findAccount(input.userId);
        await suspend(input.userId, input.suspended);
        getLogger().info("dozo.admin.account_status", {
          "admin.id": context.actor.userId,
          "user.id": input.userId,
          suspended: input.suspended,
        });
        return { suspended: input.suspended };
      }),

      ...dozoAdminGrantRoutes(scope).dozoAdmin,

      ...dozoAdminBanRoutes(scope).dozoAdmin,

      /**
       * Suspends the account, so it does nothing more while its content goes, then deletes it the
       * way its own "delete my account" does. A failure part way leaves it suspended, and deleting
       * again resumes. The deletion records its own security event once the account is gone.
       */
      deleteUser: admin.dozoAdmin.deleteUser.handler(async ({ context, input }) => {
        // The caller is one, so this also keeps an admin from deleting their own account.
        if (await isAdmin(deps, input.userId))
          throw new ClientError("BAD_REQUEST", "An admin account cannot be deleted");
        const { auth } = requireWiring();
        await findAccount(input.userId);
        await suspend(input.userId, true);
        // Before anything goes: the deletion's own event names nobody, and comes last.
        await recordSecurityEvent({
          type: "auth.account.deactivated",
          userId: input.userId,
          metadata: { by: "operator", admin: context.actor.userId, reason: "deletion" },
        });
        const deleted = await runAsSystem("delete an account from the admin page", () =>
          deleteAccountAsOperator(auth, input.userId),
        );
        if (!deleted) throw new ClientError("NOT_FOUND", "Account not found");
        getLogger().info("dozo.admin.account_delete", {
          "admin.id": context.actor.userId,
          "user.id": input.userId,
        });
        return { ok: true as const };
      }),

      ...dozoAdminComputerRoutes(ctx, scope).dozoAdmin,

      billing: dozoAdminBillingRoutes(ctx, wiring?.payments),
      funnel: dozoAdminFunnelRoutes(ctx),
      plans: dozoAdminPlansRoutes(ctx, wiring?.payments),
      accessGrants: dozoAdminAccessRoutes(ctx),
    },
  };
}

/**
 * The name the router imports: upstream's routes, plus the admin page's, the cache share, the
 * apps' product events and the review of what was typed while teaching.
 */
export function spendingLimitRoutes(ctx: RouterContext) {
  return {
    ...upstreamSpendingLimitRoutes(ctx),
    ...dozoAdminRoutes(ctx),
    ...dozoUsageRoutes(ctx),
    ...dozoEventsRoutes(ctx),
    ...dozoTeachRoutes(ctx),
  };
}
