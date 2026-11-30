/** Signing a hosted account in on a local server, or linking it to the signed-in user. */

import { bestEffort } from "@rakazo/logging";
import type { GenericEndpointContext, User } from "better-auth";
import { APIError, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { HOSTED_PROVIDER_ID } from "./dozo-hosted-login-config.js";
import type { HostedLoginPrisma, Locked } from "./dozo-hosted-login-mode.js";
import { adoptEmail, adoptUser, unlinkedUsers } from "./dozo-hosted-login-mode.js";
import type { HostedLoginClaims } from "./dozo-hosted-login-token.js";
import { RELAY_SESSION_USER_AGENT } from "./dozo-relay-session.js";

/**
 * Links the signed-in user's own account to the hosted account, as the start asked: the session
 * that finishes must be the one that started, and neither side may be linked already. Their
 * password goes, so once every account is linked the server signs in only with the hosted one.
 */
export async function linkSignedInUser(
  ctx: GenericEndpointContext,
  claims: HostedLoginClaims,
  userId: string,
  lock: Locked,
): Promise<boolean> {
  const session = await getSessionFromCtx(ctx);
  if (!session || fromPhone(session) || session.user.id !== userId) return false;
  const adapter = ctx.context.internalAdapter;
  return lock(async () => {
    const owner = await adapter.findAccountOwnerByKey({
      providerId: HOSTED_PROVIDER_ID,
      accountId: claims.sub,
    });
    if (owner) return false;
    const accounts = await adapter.findAccounts(userId);
    if (accounts.some((account) => account.providerId === HOSTED_PROVIDER_ID)) return false;
    await adapter.linkAccount({ userId, providerId: HOSTED_PROVIDER_ID, accountId: claims.sub });
    // From now on the hosted account says who this is: its address and name, as a sign-in would.
    await refreshed(ctx, session.user, claims);
    // The password and the passkeys go: the account now signs in with the hosted one only.
    await ctx.context.adapter.deleteMany({
      model: "account",
      where: [
        { field: "userId", value: userId },
        { field: "providerId", value: "credential" },
      ],
    });
    if ("passkey" in ctx.context.tables)
      await ctx.context.adapter.deleteMany({
        model: "passkey",
        where: [{ field: "userId", value: userId }],
      });
    return true;
  });
}

/** A session a paired phone signed in with (`dozo-relay-session.ts`). */
export const fromPhone = (session: { session: { userAgent?: string | null } }) =>
  session.session.userAgent === RELAY_SESSION_USER_AGENT;

/**
 * The local user the hosted account signs in as, under the install lock: the one linked to it;
 * else, while no hosted account is linked and no user of the server's own is left, a user marked
 * to be linked (`ADOPT_PREFIX`: one unlinked on the computer, whichever account signs in, or one
 * a first sign-in of this address left without its link); else a new user. The install keeps
 * the first hosted account that signs in and refuses any other.
 *
 * A new user and its link are two writes (the auth library's database adapter runs without
 * transactions here), so the address is marked first: a crash between them leaves a user the next
 * sign-in of that address links instead of refusing.
 */
async function hostedUser(
  ctx: GenericEndpointContext,
  claims: HostedLoginClaims,
  lock: Locked,
  prisma: HostedLoginPrisma,
): Promise<{ user: User; created: boolean } | null> {
  const adapter = ctx.context.internalAdapter;
  const email = claims.email.toLowerCase();
  return lock(async () => {
    const owner = await adapter.findAccountOwnerByKey({
      providerId: HOSTED_PROVIDER_ID,
      accountId: claims.sub,
    });
    if (owner?.kind === "owned")
      return { user: await refreshed(ctx, owner.user, claims), created: false };
    const hostedAccounts = await ctx.context.adapter.count({
      model: "account",
      where: [{ field: "providerId", value: HOSTED_PROVIDER_ID }],
    });
    if (hostedAccounts > 0) return null;
    // Read again under the lock: a legacy account keeps hosted sign-in closed.
    const unlinked = await unlinkedUsers(prisma);
    if (unlinked.some((user) => user.adopt === null)) return null;
    const adopt =
      unlinked.find((user) => user.adopt === "user") ??
      unlinked.find((user) => user.adopt === "email" && user.email === email);
    let user: User | null;
    if (adopt) {
      user = await adapter.findUserById(adopt.id);
    } else {
      if (await adapter.findUserByEmail(email)) return null;
      await adapter.createVerificationValue({
        identifier: adoptEmail(email),
        value: "1",
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      user = await adapter.createUser(
        { email, name: claims.name, emailVerified: claims.email_verified },
        { method: "oauth", oauth: { providerId: HOSTED_PROVIDER_ID } },
      );
    }
    if (!user) return null;
    await adapter.linkAccount({
      userId: user.id,
      providerId: HOSTED_PROVIDER_ID,
      accountId: claims.sub,
    });
    for (const identifier of [adoptUser(user.id), adoptEmail(email)])
      await adapter.deleteVerificationByIdentifier(identifier);
    return { user: adopt ? await refreshed(ctx, user, claims) : user, created: !adopt };
  });
}

/** The user with the hosted account's current address and name, unless another user has it. */
async function refreshed(ctx: GenericEndpointContext, user: User, claims: HostedLoginClaims) {
  const email = claims.email.toLowerCase();
  if (user.email === email && user.name === claims.name) return user;
  const adapter = ctx.context.internalAdapter;
  const taken = user.email !== email && Boolean(await adapter.findUserByEmail(email));
  return adapter.updateUser(user.id, {
    ...(taken ? {} : { email, emailVerified: claims.email_verified }),
    name: claims.name,
  });
}

/**
 * Opens a session for the hosted account's local user. The session hook still decides admission;
 * a user created for a refused sign-in is removed again.
 */
export async function signInHostedUser(
  ctx: GenericEndpointContext,
  claims: HostedLoginClaims,
  lock: Locked,
  prisma: HostedLoginPrisma,
): Promise<boolean> {
  const found = await hostedUser(ctx, claims, lock, prisma);
  if (!found) return false;
  const { user, created } = found;
  try {
    const session = await ctx.context.internalAdapter.createSession(user.id);
    await setSessionCookie(ctx, { session, user });
    return true;
  } catch (error) {
    if (!(error instanceof APIError)) throw error;
    if (created)
      await bestEffort(
        "remove refused hosted user",
        ctx.context.internalAdapter.deleteUser(user.id),
      );
    return false;
  }
}
