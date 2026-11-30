/** Giving an account's organization a plan by hand, and ending the one it was given. */

import { ClientError } from "@rakazo/core";
import {
  IsolationError,
  ownedOrganizationId,
  recordAuditEvent,
  revokePlanGrant,
  runAsSystem,
  setPlanGrant,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { plansOf } from "./dozo-admin-members.js";
import type { DozoAdminScope } from "./dozo-admin-scope.js";

/** How far ahead an admin can end a granted plan. */
const DOZO_ADMIN_PLAN_MAX_YEARS = 5;

/** The end of a granted plan: required, in the future and within `DOZO_ADMIN_PLAN_MAX_YEARS`. */
function grantEnd(value: string | undefined, now: Date): Date {
  if (!value) throw new ClientError("BAD_REQUEST", "An end date is required");
  const endsAt = new Date(value);
  const latest = new Date(now);
  latest.setUTCFullYear(latest.getUTCFullYear() + DOZO_ADMIN_PLAN_MAX_YEARS);
  if (endsAt <= now) throw new ClientError("BAD_REQUEST", "The end date must be in the future");
  if (endsAt > latest)
    throw new ClientError(
      "BAD_REQUEST",
      `The end date must be within ${DOZO_ADMIN_PLAN_MAX_YEARS} years`,
    );
  return endsAt;
}

export function dozoAdminGrantRoutes(scope: DozoAdminScope) {
  const { prisma, wiring, admin, accounts } = scope;
  return {
    dozoAdmin: {
      /**
       * Gives the account's own organization a plan by hand, or ends the one it was given. The
       * subscription sync never touches it and a grant ends by its own date. Both are audited.
       */
      setPlan: admin.dozoAdmin.setPlan.handler(async ({ context, input }) => {
        const now = new Date();
        const grant = input.tier ? { tier: input.tier, endsAt: grantEnd(input.endsAt, now) } : null;
        const target = await runAsSystem(
          "find an account's organization for the admin page",
          async () => {
            const user = await prisma.user.findFirst({
              where: { ...accounts, id: input.userId },
              select: { id: true, email: true },
            });
            if (!user) throw new ClientError("NOT_FOUND", "Account not found");
            const organizationId = await ownedOrganizationId(prisma, user.id).catch((error) => {
              if (error instanceof IsolationError)
                throw new ClientError("NOT_FOUND", "Account has no organization of its own");
              throw error;
            });
            return { user, organizationId };
          },
        );
        const { organizationId } = target;
        // Setting a plan always changes it; ending one changes it only when there was one.
        const changed = await runAsSystem("change a granted plan for the admin page", async () => {
          if (!grant) return revokePlanGrant(prisma, organizationId);
          await setPlanGrant(prisma, {
            organizationId,
            ...grant,
            grantedById: context.actor.userId,
            note: input.note,
          });
          return true;
        });
        // The mail before the end is queued after, and never fails the change: it reports its own
        // failures, and the hourly sweep queues a reminder that is missing.
        if (changed) await wiring?.planChanged?.(organizationId);
        // The organization reads its own audit log, so the event carries neither the admin's
        // email nor the internal note (which stays on the grant row), only the admin's opaque id:
        // a new grant overwrites the row's `grantedById` and ending one deletes the row, so this
        // is the lasting record of who did it. It is a second write because the audit primitive
        // opens its own transaction and takes none.
        if (changed)
          await recordAuditEvent({
            action: grant ? "plan.granted" : "plan.grant_ended",
            actor: { type: "system", label: "Operator" },
            organizationId,
            target: { type: "user", id: target.user.id },
            metadata: {
              adminId: context.actor.userId,
              tier: grant?.tier ?? null,
              endsAt: grant?.endsAt.toISOString() ?? null,
            },
          });
        getLogger().info("dozo.admin.plan", {
          "admin.id": context.actor.userId,
          "user.id": input.userId,
          "plan.tier": grant?.tier ?? null,
          "plan.ends_at": grant?.endsAt.toISOString() ?? null,
        });
        const planOf = await runAsSystem("read a plan for the admin page", () =>
          plansOf(prisma, [input.userId], new Date()),
        );
        return { plan: planOf(input.userId) };
      }),
    },
  };
}
