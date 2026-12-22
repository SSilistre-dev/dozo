/** What the admin procedure groups share: the admin gate, the account filter, account helpers. */

import type { RealtimeFanout } from "@rakazo/adapter-kit";
import type { DozoPaymentLedger } from "@rakazo/adapters";
import { sandboxKindsWhere } from "@rakazo/adapters";
import type { AccountDeletionAuth } from "@rakazo/auth";
import { ClientError, MESSAGING_EMAIL_SUFFIX } from "@rakazo/core";
import { runAsSystem } from "@rakazo/db";
import { setAccountActive } from "./account/account-status.js";
import { requireAdmin } from "./auth/admins.js";
import type { DeviceStore } from "./auth/user-devices.js";
import type { RouterDeps } from "./router.js";
import type { RouterContext } from "./routes/context.js";
import { afterSpaceDeparture } from "./spaces/space-departure.js";

/** What the admin routes need from the server that the router's own dependencies do not carry. */
export interface DozoAdminWiring {
  devices: DeviceStore;
  /** While a directory provisions accounts, it owns turning them off and on. */
  directoryProvisioning: boolean;
  /** SIGNUPS_ENABLED as the environment has it; the admin's site setting wins over it. */
  signupsEnabled: string | undefined;
  /** The server's auth, whose account deletion the admin page runs for someone else. */
  auth: AccountDeletionAuth;
  /** The fanout that tells open apps a site setting changed; absent, nobody is told. */
  realtime?: RealtimeFanout;
  /** What the billing page reads payments from; absent when no payment provider is configured. */
  payments?: DozoPaymentLedger;
  /** Queues the mail before a granted plan ends; absent when the server sends no billing mail. */
  planChanged?: (organizationId: string) => Promise<void>;
}

export function dozoAdminScope(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const { prisma } = deps;
  const wiring = (deps as RouterDeps & { dozoAdmin?: DozoAdminWiring }).dozoAdmin;
  const admin = authed.use(async ({ context, next }) => {
    await requireAdmin(deps, context.actor.userId);
    return next();
  });
  // Chat-app contacts are internal rows with no sign-in; the page lists people.
  const accounts = { NOT: { email: { endsWith: MESSAGING_EMAIL_SUFFIX } } };
  // A computer on a person's own machine is theirs to stop, and costs the deployment nothing.
  const hosted = {
    state: "running",
    kind: { notIn: sandboxKindsWhere((capabilities) => capabilities.runsOnUserMachine) },
  };
  const requireWiring = () => {
    if (!wiring) throw new Error("The admin routes were built without their wiring");
    return wiring;
  };
  /** Upstream's account deactivation, for an account the page lists. */
  const suspend = async (userId: string, suspended: boolean) => {
    const { devices, directoryProvisioning } = requireWiring();
    const outcome = await setAccountActive(
      {
        prisma,
        jobs: deps.jobs,
        pushTokens: deps.pushTokens,
        devices,
        events: deps.events,
        // Else its bots would keep joining the meetings of a calendar it connected.
        meetingCalendar: deps.meetingCalendar,
        afterDeparture: (actor, departure) => afterSpaceDeparture(deps, actor, departure),
      },
      userId,
      !suspended,
      directoryProvisioning,
    );
    if (outcome === "directory")
      throw new ClientError("CONFLICT", "The identity provider manages this account");
  };
  const findAccount = async (userId: string) => {
    const user = await runAsSystem("find an account for the admin page", () =>
      prisma.user.findFirst({ where: { ...accounts, id: userId }, select: { email: true } }),
    );
    if (!user) throw new ClientError("NOT_FOUND", "Account not found");
    return user;
  };
  return { deps, prisma, wiring, admin, accounts, hosted, requireWiring, suspend, findAccount };
}

export type DozoAdminScope = ReturnType<typeof dozoAdminScope>;
