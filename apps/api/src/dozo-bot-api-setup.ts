import type { RouterClient } from "@orpc/server";
import { createRouterClient, onError } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem, runAsTenant, takeDozoApiMinute, touchDozoAccessToken } from "@rakazo/db";
import type { Context } from "hono";
import type { DozoTokenCaller } from "./dozo-access-tokens.js";
import { dozoTokenAuthenticator } from "./dozo-access-tokens.js";
import { dozoTokenBotIds, dozoTokenReachesBot } from "./dozo-token-bots.js";
import type { createRouter } from "./router.js";
import { handleRpcError } from "./rpc-errors.js";

// What the bot API is limited by and set up with: its rates, the client it calls the app through
// and its dependencies (see dozo-bot-api.ts).

/** Requests one token may make a minute, across every API instance. */
export const DOZO_BOT_API_REQUESTS_PER_MINUTE = 60;
/** Messages one account may send a minute with all its tokens together, across every instance. */
export const DOZO_BOT_API_SENDS_PER_MINUTE = 20;
/** Messages one token may send a minute, so one busy token leaves room for the account's others. */
export const DOZO_BOT_API_TOKEN_SENDS_PER_MINUTE = 10;
/** Requests one address may make a minute before its token is even looked up, in each process. */
export const DOZO_BOT_API_ADDRESS_PER_MINUTE = 120;
/** Streams one token may hold open at once, in each API process. */
export const DOZO_BOT_API_STREAMS_PER_TOKEN = 3;
/** A stream ends after this with `status: running`; the client resumes from the last id it saw. */
export const DOZO_BOT_API_STREAM_MAX_MS = 10 * 60_000;

type AppClient = RouterClient<ReturnType<typeof createRouter>>;

/** The only procedures a token reaches. Settings, billing, members and tokens are not among them. */
export type DozoBotApiClient = {
  bots: Pick<AppClient["bots"], "list">;
  threads: Pick<AppClient["threads"], "head" | "send" | "messages" | "subscribe">;
  dozoChatExport: Pick<AppClient["dozoChatExport"], "markdown">;
  dozoChats: Pick<AppClient["dozoChats"], "list">;
};

export type DozoBotApiContext = {
  actor: Actor;
  signal: AbortSignal;
  /** Asked again while a stream is open, so a revoked token ends it. */
  stillAuthorized: () => Promise<boolean>;
  /** The token the call came with, which an open chat stream checks before anything new. */
  dozoAccessTokenId: string;
};

export type DozoBotApiDeps = {
  authenticate: (authorization: string | undefined) => Promise<DozoTokenCaller | null>;
  /** The app's own procedures, called in process as the token's member. */
  connect: (context: DozoBotApiContext) => DozoBotApiClient;
  /** A run's status, if the run is in the thread; read as the member. */
  runStatus: (actor: Actor, threadId: string, runId: string) => Promise<string | null>;
  /** The bots the token reaches: its member's own (dozo-token-bots.ts), read as the member. */
  ownBots: (caller: DozoTokenCaller) => Promise<ReadonlySet<string>>;
  /** Whether the token reaches this one bot, by the same rule. */
  ownsBot: (caller: DozoTokenCaller, botId: string) => Promise<boolean>;
  touch: (tokenId: string) => Promise<void>;
  /** Counts one for `key` this minute, shared by every instance; false past `limit`. */
  take: (key: string, limit: number) => Promise<boolean>;
  clientIp: (c: Context) => string | undefined;
  now?: () => number;
  streamMaxMs?: number;
};

/** The app's router as the bot API's client: errors are translated as the RPC handler does. */
export function dozoRouterConnector(router: ReturnType<typeof createRouter>) {
  return (context: DozoBotApiContext): DozoBotApiClient =>
    createRouterClient(router, {
      context,
      interceptors: [onError((error, { path, signal }) => handleRpcError(error, path, signal))],
    });
}

/** The production dependencies: tokens and runs in Postgres. */
export function dozoBotApiDeps(
  prisma: PrismaClient,
  router: ReturnType<typeof createRouter>,
  clientIp: DozoBotApiDeps["clientIp"],
): DozoBotApiDeps {
  return {
    authenticate: dozoTokenAuthenticator(prisma),
    connect: dozoRouterConnector(router),
    runStatus: async (actor, threadId, runId) =>
      (
        await runAsTenant(actor, () =>
          prisma.run.findFirst({
            where: { id: runId, threadId, spaceId: actor.spaceId },
            select: { status: true },
          }),
        )
      )?.status ?? null,
    ownBots: (caller) =>
      runAsTenant(caller.actor, () => dozoTokenBotIds(prisma, caller.actor, caller.botId)),
    ownsBot: (caller, botId) =>
      runAsTenant(caller.actor, () =>
        dozoTokenReachesBot(prisma, caller.actor, caller.botId, botId),
      ),
    touch: (tokenId) =>
      runAsSystem("mark an access token used", () => touchDozoAccessToken(prisma, tokenId)),
    take: (key, limit) =>
      runAsSystem("count bot API requests", () => takeDozoApiMinute(prisma, key, limit)),
    clientIp,
  };
}
