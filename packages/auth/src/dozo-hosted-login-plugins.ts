/** The auth plugins of the hosted account's two sides: the issuer and the local verifier. */

import type { KeyObject } from "node:crypto";
import { createHash, randomBytes } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  sessionMiddleware,
} from "better-auth/api";
import type { HostedLoginConfig } from "./dozo-hosted-login-config.js";
import {
  HOSTED_LOGIN_PATH,
  HOSTED_PROVIDER_ID,
  loopbackCallback,
} from "./dozo-hosted-login-config.js";
import type { HostedLoginPrisma, Locked } from "./dozo-hosted-login-mode.js";
import {
  closedOnLocalServer,
  installLock,
  legacyAccounts,
  openInLegacyMode,
} from "./dozo-hosted-login-mode.js";
import type { HostedLoginClaims } from "./dozo-hosted-login-token.js";
import {
  HostedLoginError,
  issuerKeys,
  publicJwk,
  signLoginToken,
  verifyLoginToken,
} from "./dozo-hosted-login-token.js";
import { fromPhone, linkSignedInUser, signInHostedUser } from "./dozo-hosted-login-users.js";

/** The hosted web page that asks the user to agree (`apps/web/src/pages/dozo-hosted-login.tsx`). */
export const HOSTED_LOGIN_PAGE = "/dozo/hosted-login";
/** How long a started sign-in may take, on the local clock. */
export const NONCE_LIFETIME_SECONDS = 5 * 60;
/** How long a session on a local server lasts, renewed by use (the library's default is a week). */
export const LOCAL_SESSION_DAYS = 90;
const LOCAL_SESSION_SECONDS = LOCAL_SESSION_DAYS * 24 * 60 * 60;
/** Where a refused sign-in comes back, with why when the person can act on it. */
export const SIGN_IN_ERRORS = {
  failed: "hosted_login_failed",
  clock: "hosted_login_clock",
} as const;

const NONCE_COOKIE = "dozo_hosted_login";
const NONCE_PREFIX = "dozo-hosted-login:";
const NONCE = /^[A-Za-z0-9_-]{43}$/;

const nonceIdentifier = (nonce: string) =>
  `${NONCE_PREFIX}${createHash("sha256").update(nonce).digest("hex")}`;

export type HostedLoginDeps = {
  prisma: HostedLoginPrisma;
  webOrigin: string;
  config?: HostedLoginConfig;
  fetcher?: typeof fetch;
  lock?: Locked;
};

const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

type RateLimit = NonNullable<BetterAuthPlugin["rateLimit"]>;

export function issuerPlugin(
  { signingKey, overlapKey }: { signingKey: KeyObject; overlapKey?: KeyObject },
  deps: HostedLoginDeps,
  rateLimit: RateLimit,
): BetterAuthPlugin {
  const keys = [signingKey, ...(overlapKey ? [overlapKey] : [])].map(publicJwk);
  const webOrigin = new URL(deps.webOrigin).origin;
  return {
    id: "dozo-hosted-login-issuer",
    rateLimit,
    endpoints: {
      dozoHostedLoginKeys: createAuthEndpoint(
        `${HOSTED_LOGIN_PATH}/keys`,
        { method: "GET" },
        // The API marks every /api/auth reply no-store (apps/api/src/app.ts), so no cache holds
        // these; a computer keeps them in memory (issuerKeys).
        async (ctx) => ctx.json({ keys }),
      ),
      // Only the web app's own page, after the user agreed, with their session: a request from
      // anywhere else, or a page that only links here, gets nothing.
      dozoHostedLoginIssue: createAuthEndpoint(
        `${HOSTED_LOGIN_PATH}/issue`,
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          if (ctx.headers?.get("origin") !== webOrigin) throw new APIError("FORBIDDEN");
          const body = (ctx.body ?? {}) as { audience?: unknown; return?: unknown };
          const audience = typeof body.audience === "string" ? body.audience : "";
          const back = loopbackCallback(typeof body.return === "string" ? body.return : "");
          if (!NONCE.test(audience) || !back) throw new APIError("BAD_REQUEST");
          const { user } = ctx.context.session;
          back.searchParams.set(
            "token",
            signLoginToken(signingKey, {
              iss: webOrigin,
              sub: user.id,
              aud: audience,
              email: user.email,
              email_verified: user.emailVerified === true,
              name: user.name ?? "",
            }),
          );
          for (const [name, value] of Object.entries(noStore)) ctx.setHeader(name, value);
          return ctx.json({ url: back.href });
        },
      ),
    },
  };
}

export function verifierPlugin(
  issuer: string,
  deps: HostedLoginDeps,
  rateLimit: RateLimit,
): BetterAuthPlugin {
  const keyFor = issuerKeys(issuer, deps.fetcher);
  const lock = deps.lock ?? installLock(deps.prisma);
  const webOrigin = new URL(deps.webOrigin).origin;
  const back = (error?: keyof typeof SIGN_IN_ERRORS) =>
    new URL(error ? `/sign-in?error=${SIGN_IN_ERRORS[error]}` : "/", webOrigin).href;
  return {
    id: "dozo-hosted-login",
    rateLimit,
    // New sessions (the options the library's adapter reads) and their renewal and cookie (the
    // context's session settings) both take the local lifetime.
    init: (context) => ({
      options: { session: { expiresIn: LOCAL_SESSION_SECONDS } },
      context: { sessionConfig: { ...context.sessionConfig, expiresIn: LOCAL_SESSION_SECONDS } },
    }),
    hooks: {
      before: [
        {
          // Closed, but for password and passkey sign-in while legacy accounts are left.
          matcher: (ctx) => closedOnLocalServer(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            if (openInLegacyMode(ctx.path ?? "") && (await legacyAccounts(deps.prisma))) return;
            throw new APIError("NOT_FOUND");
          }),
        },
      ],
    },
    endpoints: {
      // Only the local page's own request: a page elsewhere cannot start one. `link` links the
      // signed-in user's own account instead of signing in, which is how a server with password
      // accounts moves to the hosted account; plain sign-in waits until none is left.
      dozoHostedLoginStart: createAuthEndpoint(
        `${HOSTED_LOGIN_PATH}/start`,
        { method: "POST" },
        async (ctx) => {
          if (ctx.headers?.get("origin") !== webOrigin) throw new APIError("FORBIDDEN");
          const link = (ctx.body as { link?: unknown } | undefined)?.link === true;
          let purpose = "1";
          if (link) {
            const session = await getSessionFromCtx(ctx);
            if (!session) throw new APIError("UNAUTHORIZED");
            // A paired phone's session may not change how the account signs in.
            if (fromPhone(session)) throw new APIError("FORBIDDEN");
            const accounts = await ctx.context.internalAdapter.findAccounts(session.user.id);
            if (accounts.some((account) => account.providerId === HOSTED_PROVIDER_ID))
              throw new APIError("CONFLICT");
            purpose = `link:${session.user.id}`;
          } else if (await legacyAccounts(deps.prisma)) {
            throw new APIError("FORBIDDEN");
          }
          const now = new Date();
          // Started sign-ins nobody finished go, so asking again and again keeps no rows.
          await ctx.context.adapter.deleteMany({
            model: "verification",
            where: [
              { field: "identifier", operator: "starts_with", value: NONCE_PREFIX },
              { field: "expiresAt", operator: "lt", value: now },
            ],
          });
          const nonce = randomBytes(32).toString("base64url");
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: nonceIdentifier(nonce),
            value: purpose,
            expiresAt: new Date(now.getTime() + NONCE_LIFETIME_SECONDS * 1000),
          });
          const cookie = ctx.context.createAuthCookie(NONCE_COOKIE, {
            maxAge: NONCE_LIFETIME_SECONDS,
          });
          await ctx.setSignedCookie(cookie.name, nonce, ctx.context.secret, cookie.attributes);
          const page = new URL(HOSTED_LOGIN_PAGE, issuer);
          page.searchParams.set("audience", nonce);
          page.searchParams.set("return", `${ctx.context.baseURL}${HOSTED_LOGIN_PATH}/callback`);
          return ctx.json({ url: page.href });
        },
      ),
      dozoHostedLoginCallback: createAuthEndpoint(
        `${HOSTED_LOGIN_PATH}/callback`,
        { method: "GET" },
        async (ctx) => {
          for (const [name, value] of Object.entries(noStore)) ctx.setHeader(name, value);
          const cookie = ctx.context.createAuthCookie(NONCE_COOKIE);
          const nonce = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
          const token = typeof ctx.query?.token === "string" ? ctx.query.token : "";
          if (!nonce || !NONCE.test(nonce) || !token) throw ctx.redirect(back("failed"));
          let claims: HostedLoginClaims;
          try {
            claims = await verifyLoginToken(token, { issuer, audience: nonce, keyFor });
          } catch (error) {
            ctx.context.logger.warn(
              error instanceof HostedLoginError ? error.message : "Hosted login keys unavailable",
            );
            // A token signed for this sign-in but out of time: the computer's clock is off.
            const clock = error instanceof HostedLoginError && error.reason === "expired";
            throw ctx.redirect(back(clock ? "clock" : "failed"));
          }
          // Only a token made for this browser's sign-in ends it; anything else leaves it waiting.
          ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
          const identifier = nonceIdentifier(nonce);
          const purpose = (await ctx.context.internalAdapter.findVerificationValue(identifier))
            ?.value;
          // Single use, across instances: only the request that deletes the row goes on.
          const used = await ctx.context.adapter.deleteMany({
            model: "verification",
            where: [
              { field: "identifier", value: identifier },
              { field: "expiresAt", operator: "gt", value: new Date() },
            ],
          });
          if (used !== 1 || !purpose) throw ctx.redirect(back("failed"));
          let done: boolean;
          try {
            done = purpose.startsWith("link:")
              ? await linkSignedInUser(ctx, claims, purpose.slice("link:".length), lock)
              : await signInHostedUser(ctx, claims, lock, deps.prisma);
          } catch (error) {
            // A refusal from the auth library: answered like any other, never as a raw error.
            if (!(error instanceof APIError)) throw error;
            done = false;
          }
          throw ctx.redirect(back(done ? undefined : "failed"));
        },
      ),
    },
  };
}
