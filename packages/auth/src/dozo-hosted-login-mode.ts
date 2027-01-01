/** What mode a local server is in: the paths it closes, its legacy accounts, its install lock. */

import { MESSAGING_EMAIL_SUFFIX } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { advisoryLock, dozoHostedLoginLock } from "@rakazo/db";
import type { HostedLoginConfig } from "./dozo-hosted-login-config.js";
import { HOSTED_PROVIDER_ID, hostedLoginConfig } from "./dozo-hosted-login-config.js";

/**
 * What a local server closes: every other way to sign in, to create an account, or to add or
 * change a credential or the address, since the account lives on the hosted server.
 */
const CLOSED_PREFIXES = [
  "/reset-password",
  "/sign-in/",
  "/sign-up/",
  "/passkey/",
  "/email-otp/",
  "/forget-password",
  "/callback/",
  "/oauth2/",
];
const CLOSED_PATHS = new Set([
  "/request-password-reset",
  "/change-password",
  "/set-password",
  "/change-email",
  "/link-social",
  "/send-verification-email",
  "/verify-email",
]);

/**
 * What stays open while the server is in legacy mode: signing in with a password or a passkey,
 * and the owner's own password upkeep. Making new accounts and every other way in stay closed.
 */
export function openInLegacyMode(path: string): boolean {
  return (
    path === "/sign-in/email" ||
    path === "/request-password-reset" ||
    path === "/change-password" ||
    path.startsWith("/reset-password") ||
    path.startsWith("/passkey/")
  );
}

export function closedOnLocalServer(path: string): boolean {
  return CLOSED_PATHS.has(path) || CLOSED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export type HostedLoginPrisma = Pick<PrismaClient, "$transaction" | "user" | "verification">;
export type Locked = <T>(work: () => Promise<T>) => Promise<T>;

/**
 * Runs `work` alone across every process of the local server: a Postgres advisory lock held by a
 * transaction, as the single-account admission does, so two first sign-ins cannot both create
 * an account. It is only a lock: `work` writes over other connections, outside this transaction,
 * and is a few short queries, well inside the timeout.
 */
export function installLock(prisma: Pick<PrismaClient, "$transaction">): Locked {
  return (work) =>
    prisma.$transaction(
      async (tx) => {
        await advisoryLock(tx, dozoHostedLoginLock());
        return work();
      },
      { timeout: 30_000 },
    );
}

type ModePrisma = Pick<PrismaClient, "user" | "verification">;

/**
 * Marks a user the next hosted sign-in links, whichever hosted account it is (`user:<id>`, left by
 * `dozo-unlink-hosted`), or the user made for an address whose first sign-in may not have reached
 * its link (`email:<address>`, written before that user is made). Nothing else makes a user
 * adoptable, so a user the server made any other way is never handed to a hosted account.
 */
export const ADOPT_PREFIX = "dozo-hosted-adopt:";
export const adoptUser = (id: string) => `${ADOPT_PREFIX}user:${id}`;
export const adoptEmail = (email: string) => `${ADOPT_PREFIX}email:${email}`;

type Unlinked = { id: string; email: string; adopt: "user" | "email" | null };

/** The users not linked to a hosted account, each with whether a hosted sign-in may link it. */
export async function unlinkedUsers(prisma: ModePrisma): Promise<Unlinked[]> {
  const [users, marks] = await Promise.all([
    prisma.user.findMany({
      where: {
        accounts: { none: { providerId: HOSTED_PROVIDER_ID } },
        NOT: { email: { endsWith: MESSAGING_EMAIL_SUFFIX } },
      },
      select: { id: true, email: true, accounts: { select: { id: true }, take: 1 } },
      take: 50,
    }),
    prisma.verification.findMany({
      where: { identifier: { startsWith: ADOPT_PREFIX } },
      select: { identifier: true },
    }),
  ]);
  const marked = new Set(marks.map((mark) => mark.identifier));
  return users.map((user) => ({
    id: user.id,
    email: user.email,
    adopt: marked.has(adoptUser(user.id))
      ? "user"
      : // Only a user still without any account: one with a password is the owner's own.
        user.accounts.length === 0 && marked.has(adoptEmail(user.email))
        ? "email"
        : null,
  }));
}

/**
 * Whether a local server still has a user of its own, not linked to a hosted account and not
 * marked to be: it then keeps password and passkey sign-in and offers linking instead of hosted
 * sign-in ("legacy" mode).
 */
export async function legacyAccounts(prisma: ModePrisma): Promise<boolean> {
  return (await unlinkedUsers(prisma)).some((user) => user.adopt === null);
}

/**
 * The public capabilities for this server: `hostedLogin`, it signs in only with the hosted
 * account; `hostedLink`, it still has password accounts, which a signed-in user may link.
 */
export async function hostedLoginCapabilities(
  prisma: ModePrisma,
  config: HostedLoginConfig = hostedLoginConfig(),
): Promise<{ hostedLogin: boolean; hostedLink: boolean }> {
  if (config?.mode !== "verifier") return { hostedLogin: false, hostedLink: false };
  const legacy = await legacyAccounts(prisma);
  return { hostedLogin: !legacy, hostedLink: legacy };
}
