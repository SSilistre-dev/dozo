/** The admin page's ban list: entries listed, added and lifted, and the accounts they cover. */

import { addBan, banDomainSpellings, banEntry, banKeys, listBans, removeBan } from "@rakazo/auth";
import { ClientError } from "@rakazo/core";
import { recordSecurityEvent, runAsSystem } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { DozoAdminScope } from "./dozo-admin-scope.js";

export function dozoAdminBanRoutes(scope: DozoAdminScope) {
  const { deps, prisma, admin, accounts, requireWiring, suspend, findAccount } = scope;
  /** The list is a setting of the deployment; the event's user is the admin who changed it. */
  const recordBanChange = (adminId: string, change: "added" | "removed", entry: string) =>
    recordSecurityEvent({
      type: "deployment.settings.changed",
      userId: adminId,
      metadata: { setting: "ban_list", change, entry },
    });
  /** The active accounts a ban entry refuses; the domain narrows the read, banKeys decides. */
  const coveredAccounts = async (entry: string) => {
    const domain = entry.slice(entry.lastIndexOf("@") + 1);
    const rows = await runAsSystem("find the accounts a ban covers", () =>
      prisma.user.findMany({
        where: {
          ...accounts,
          deactivatedAt: null,
          OR: banDomainSpellings(domain).map((spelling) => ({
            email: { endsWith: spelling, mode: "insensitive" as const },
          })),
        },
        select: { id: true, email: true },
      }),
    );
    return rows.filter((row) => banKeys(row.email).includes(entry)).map((row) => row.id);
  };

  return {
    dozoAdmin: {
      bans: admin.dozoAdmin.bans.handler(async () => ({
        bans: (await listBans(prisma)).map((ban) => ({
          value: ban.value,
          createdAt: ban.createdAt.toISOString(),
        })),
      })),

      /**
       * A listed address or domain is refused at sign-up and sign-in, and its open sessions stop
       * being admitted. Every account it covers is suspended first, so a suspension the directory
       * refuses lists nothing. No entry may cover an admin's address: it would lock the admin out.
       */
      ban: admin.dozoAdmin.ban.handler(async ({ context, input }) => {
        const userId = "userId" in input ? input.userId : undefined;
        if (userId) requireWiring();
        const value = banEntry(
          "userId" in input ? (await findAccount(input.userId)).email : input.value,
        );
        if (!value) throw new ClientError("BAD_REQUEST", "Enter an email address or a domain");
        if ((deps.env.adminEmails ?? []).some((email) => banKeys(email).includes(value)))
          throw new ClientError("BAD_REQUEST", "An admin account cannot be banned");
        for (const id of userId ? [userId] : await coveredAccounts(value)) await suspend(id, true);
        await addBan(prisma, value, context.actor.userId);
        await recordBanChange(context.actor.userId, "added", value);
        getLogger().info("dozo.admin.ban", {
          "admin.id": context.actor.userId,
          "user.id": userId,
          ban: value,
          banned: true,
        });
        return { value };
      }),

      /** Lifts the entry only: an account suspended with it stays suspended until restored. */
      unban: admin.dozoAdmin.unban.handler(async ({ context, input }) => {
        // As stored; an entry from before a change of form is still found as typed.
        const value = banEntry(input.value) ?? input.value;
        await removeBan(prisma, value);
        await recordBanChange(context.actor.userId, "removed", value);
        getLogger().info("dozo.admin.ban", {
          "admin.id": context.actor.userId,
          ban: value,
          banned: false,
        });
        return { ok: true as const };
      }),
    },
  };
}
