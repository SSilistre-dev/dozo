import { createHmac } from "node:crypto";
import { relayAgentProofMessage } from "@rakazo/contracts";
import { secretEquals } from "@rakazo/core/node/secret-equals";
import type { PrismaClient } from "@rakazo/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { makeSignature } from "better-auth/crypto";
import {
  computerSignedIn,
  markSignedOut,
  RELAY_SESSION_USER_AGENT,
  revokeRelaySessionsOf,
} from "./dozo-relay-session-records.js";

export type { RelaySessionAuth, RelaySessionPrisma } from "./dozo-relay-session-records.js";
export {
  issueRelaySession,
  RECENT_SESSION_MS,
  RELAY_SESSION_USER_AGENT,
  revokeRelaySession,
  revokeRelaySessionsOf,
} from "./dozo-relay-session-records.js";

/**
 * A paired phone's sign-in, given by the user's own computer (`dozo/relay/agent/README.md`, Phone
 * sign-in). The local server signs the phone in as the one account it has. Only the computer's
 * relay agent may ask, and only after the user approved the phone on the computer; the agent
 * proves it holds the key it shares with this server (`DOZO_RELAY_AGENT_KEY`). Each channel gets
 * one session, ever: after it ends the phone pairs again. Without the key, none of this is wired.
 */

/** The requests that sign the user out on the computer: this session, or all of them. */
const SIGN_OUT_PATHS = new Set(["/sign-out", "/revoke-sessions"]);
/** What a phone's session may not do: end other sessions or change how the account signs in. */
const COMPUTER_ONLY_PATHS = [
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/change-password",
  "/set-password",
  "/change-email",
  "/delete-user",
  "/delete-user/",
  "/request-account-deletion",
  "/email-otp/",
  "/link-social",
  "/unlink-account",
  "/passkey/",
  "/two-factor/",
  // Linking the account to a hosted one (`dozo-hosted-login.ts`).
  "/dozo/hosted-login/",
];
/** How far the agent's clock may be from this server's. */
const PROOF_WINDOW_MS = 60_000;
const AGENT_KEY = /^[a-f0-9]{64}$/;
const PROOF = /^(\d{13})\.([a-f0-9]{64})$/;

/** The key's value as configured: null when unset, an error when malformed. */
export function parseRelayAgentKey(value: string | undefined): string | null {
  const key = value?.trim();
  if (!key) return null;
  if (!AGENT_KEY.test(key)) throw new Error("DOZO_RELAY_AGENT_KEY must be 64 hexadecimal digits");
  return key;
}

let configuredKey: { key: string | null } | null = null;

/**
 * The agent's key, or null when this server gives phones no sign-in. Read once and then taken out
 * of the environment, so no process this server starts (a bot's command, a tool) inherits it.
 */
export function relayAgentKey(): string | null {
  if (!configuredKey) {
    configuredKey = { key: parseRelayAgentKey(process.env.DOZO_RELAY_AGENT_KEY) };
    delete process.env.DOZO_RELAY_AGENT_KEY;
  }
  return configuredKey.key;
}

/** For tests: read the environment again on the next call. */
export function forgetRelayAgentKey() {
  configuredKey = null;
}

/**
 * Checks the agent's proof for a request: an HMAC of the method, path, channel and time under the
 * shared key, within a minute of now, compared in constant time. The key itself never travels, so
 * whatever answers on the agent's `--origin` learns nothing it can use for long.
 */
export function agentProofMatches(
  key: string | null,
  proof: string | undefined,
  request: { method: string; path: string; channel: string },
  now = Date.now(),
): boolean {
  const match = key && proof ? PROOF.exec(proof) : null;
  if (!key || !match) return false;
  const [, time, mac] = match as unknown as [string, string, string];
  if (Math.abs(now - Number(time)) > PROOF_WINDOW_MS) return false;
  const expected = createHmac("sha256", key)
    .update(relayAgentProofMessage({ ...request, time: Number(time) }))
    .digest("hex");
  return secretEquals(mac, expected);
}

/** A session token's id part, as Better Auth reads a signed one, from a bearer header or cookie. */
function tokenPart(value: string) {
  return (value.includes("%") ? decodeURIComponent(value) : value).split(".")[0] || null;
}

/**
 * Every session a request may sign in with: its bearer token and its session cookie. A phone
 * holds the cookie's value too, so both are looked at, not only the header.
 */
function requestTokens(headers: Headers | undefined, cookieName: string) {
  const tokens: string[] = [];
  const bearer = headers?.get("authorization");
  if (bearer?.slice(0, 7).toLowerCase() === "bearer ") {
    const token = tokenPart(bearer.slice(7).trim());
    if (token) tokens.push(token);
  }
  for (const part of (headers?.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== cookieName && name !== `__Secure-${cookieName}`) continue;
    const token = tokenPart(rest.join("="));
    if (token) tokens.push(token);
  }
  return tokens;
}

/**
 * The phone sessions' rules inside Better Auth: the endpoint that makes one; a phone may not end
 * other sessions or change how the account signs in; and the phones' sessions end when the user
 * signs out on the computer, or when the user's last computer session ends by any way at all.
 */
export function dozoRelaySessions(deps: {
  prisma: Pick<PrismaClient, "session" | "verification" | "$transaction">;
}) {
  const now = () => new Date();
  return {
    id: "dozo-relay-sessions",
    endpoints: {
      // No address: only the server calls it, from `issueRelaySession`.
      dozoRelaySessionCreate: createAuthEndpoint.serverOnly({ method: "POST" }, async (context) => {
        const userId: unknown = context.query?.userId;
        if (typeof userId !== "string") throw new APIError("BAD_REQUEST");
        const session = await context.context.internalAdapter.createSession(userId, false, {
          userAgent: RELAY_SESSION_USER_AGENT,
        });
        // The signed form a bearer sign-in carries, as the session cookie holds it.
        const signature = await makeSignature(session.token, context.context.secret);
        return { id: session.id, token: `${session.token}.${signature}` };
      }),
    },
    hooks: {
      before: [
        {
          matcher: (context) =>
            COMPUTER_ONLY_PATHS.some((path) =>
              path.endsWith("/") ? context.path?.startsWith(path) : context.path === path,
            ),
          handler: createAuthMiddleware(async (context) => {
            const cookieName = context.context.authCookies.sessionToken.name;
            for (const token of requestTokens(context.headers, cookieName)) {
              const found = await context.context.internalAdapter.findSession(token);
              if (found?.session.userAgent === RELAY_SESSION_USER_AGENT) {
                throw new APIError("FORBIDDEN", { message: "Do this on your computer" });
              }
            }
          }),
        },
      ],
    },
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            delete: {
              after: async (session, context) => {
                if (session.userAgent === RELAY_SESSION_USER_AGENT) return;
                const signedOut = SIGN_OUT_PATHS.has(context?.path ?? "");
                if (signedOut) await markSignedOut(deps.prisma, session.userId);
                if (
                  !signedOut &&
                  (await computerSignedIn(deps.prisma, session.userId, now())) > 0
                ) {
                  return;
                }
                await revokeRelaySessionsOf(deps.prisma, session.userId);
              },
            },
          },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}

/** The plugin, only on a server that gives phones a sign-in; otherwise nothing changes. */
export function dozoRelaySessionsWhenKeyed(deps: Parameters<typeof dozoRelaySessions>[0]) {
  return relayAgentKey() ? [dozoRelaySessions(deps)] : [];
}
