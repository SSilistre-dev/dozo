import { ORPCError } from "@orpc/server";
import { ClientError } from "@rakazo/core";
import { bestEffort, enrichLogContext } from "@rakazo/logging";
import type { Context } from "hono";
import * as z from "zod";
import { clientErrorStatus } from "./client-error-status.js";
import type { DozoTokenCaller } from "./dozo-access-tokens.js";
import type { DozoApiChatTarget } from "./dozo-api-chats.js";
import { dozoApiChatTarget } from "./dozo-api-chats.js";
import type { DozoBotApiClient, DozoBotApiContext, DozoBotApiDeps } from "./dozo-bot-api-setup.js";
import {
  DOZO_BOT_API_ADDRESS_PER_MINUTE,
  DOZO_BOT_API_REQUESTS_PER_MINUTE,
  DOZO_BOT_API_STREAM_MAX_MS,
  DOZO_BOT_API_STREAMS_PER_TOKEN,
} from "./dozo-bot-api-setup.js";
import type { DozoSettledRun, DozoStreamFrame } from "./dozo-bot-api-stream.js";
import { dozoRunStream } from "./dozo-bot-api-stream.js";
import { throttleKey, windowCounter } from "./http/window-counter.js";

// The plumbing every bot API call goes through: the address throttle, the token, the bot and chat
// a call names, the stream places and the answer to a refusal (see dozo-bot-api.ts).

export const EVENT_STREAM_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store",
  // Proxies pass each frame on at once instead of collecting the answer.
  "x-accel-buffering": "no",
};

export const IdParam = z.string().min(1).max(200);

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 413 | 415 | 429,
    message: string,
  ) {
    super(message);
  }
}

/** The calls' shared helpers, with the address windows and open streams of this mount. */
export function dozoBotApiHelpers(deps: DozoBotApiDeps) {
  const addresses = windowCounter(60_000, deps.now);
  const openStreams = new Map<string, number>();
  const streamMaxMs = deps.streamMaxMs ?? DOZO_BOT_API_STREAM_MAX_MS;

  type Caller = DozoTokenCaller & {
    client: DozoBotApiClient;
    context: Omit<DozoBotApiContext, "signal">;
  };

  const caller = async (c: Context): Promise<Caller> => {
    // Guessing tokens costs a lookup each: an address is held back before any is made.
    // By its IPv6 /64 or IPv4 address, as other per-address limits count, so a flood of addresses
    // from one network shares a coarser window instead of filling the table for everyone. A request
    // whose address the server cannot tell would share one window with every other: refused.
    const ip = deps.clientIp(c);
    if (!ip) throw new ApiError(400, "Cannot tell where this request came from");
    if (addresses(throttleKey(ip)) > DOZO_BOT_API_ADDRESS_PER_MINUTE)
      throw new ApiError(429, "Too many requests");
    const authorization = c.req.header("authorization");
    const found = await deps.authenticate(authorization);
    if (!found) throw new ApiError(401, "Unauthorized");
    if (!(await deps.take(`token:${found.tokenId}`, DOZO_BOT_API_REQUESTS_PER_MINUTE)))
      throw new ApiError(429, "Too many requests");
    enrichLogContext({ "user.id": found.actor.userId, "space.id": found.actor.spaceId });
    void bestEffort("bot api token last used", deps.touch(found.tokenId));
    const context = {
      actor: found.actor,
      dozoAccessTokenId: found.tokenId,
      stillAuthorized: async () =>
        (await deps.authenticate(authorization))?.tokenId === found.tokenId,
    };
    return { ...found, context, client: deps.connect({ ...context, signal: c.req.raw.signal }) };
  };

  /** The bot in the path, when the token may reach it; any other answers as a missing bot. */
  const botFor = async (found: Caller, c: Context) => {
    const botId = IdParam.safeParse(c.req.param("botId"));
    if (
      !botId.success ||
      (found.botId && found.botId !== botId.data) ||
      !(await deps.ownsBot(found, botId.data))
    )
      throw new ApiError(404, "Bot not found");
    return botId.data;
  };

  /** The chat the call names with `?chat=`; without it the bot's main chat, as before. */
  const chatFor = (found: Caller, c: Context, botId: string) =>
    dozoApiChatTarget(found.client, botId, c.req.query("chat"));

  /** Holds one of the token's stream places until the stream closes. */
  const holdStream = (tokenId: string) => {
    const open = openStreams.get(tokenId) ?? 0;
    if (open >= DOZO_BOT_API_STREAMS_PER_TOKEN) throw new ApiError(429, "Too many open streams");
    openStreams.set(tokenId, open + 1);
    return () => {
      const left = (openStreams.get(tokenId) ?? 1) - 1;
      if (left > 0) openStreams.set(tokenId, left);
      else openStreams.delete(tokenId);
    };
  };

  const stream = (
    c: Context,
    found: Caller,
    input: {
      target: DozoApiChatTarget;
      runId: string;
      cursor: number;
      first?: DozoStreamFrame[];
      settled?: DozoSettledRun;
      /** A place already held for this stream; otherwise one is taken now. */
      release?: () => void;
    },
  ) => {
    const release = input.release ?? holdStream(found.tokenId);
    const body = dozoRunStream({
      runId: input.runId,
      first: input.first,
      settled: input.settled,
      signal: c.req.raw.signal,
      maxMs: streamMaxMs,
      onClose: release,
      // Its own client, so the stream's end (its time, or the reader leaving) ends the follow too.
      events: (signal) => ({
        async *[Symbol.asyncIterator]() {
          yield* await deps
            .connect({ ...found.context, signal })
            .threads.subscribe({ ...input.target, cursor: input.cursor }, { signal });
        },
      }),
    });
    return new Response(body, { headers: EVENT_STREAM_HEADERS });
  };

  const route =
    (handler: (c: Context, found: Caller) => Promise<Response>) => async (c: Context) => {
      try {
        return await handler(c, await caller(c));
      } catch (error) {
        if (error instanceof ApiError) {
          const headers: Record<string, string> = { "cache-control": "no-store" };
          if (error.status === 401) headers["www-authenticate"] = "Bearer";
          if (error.status === 429) headers["retry-after"] = "60";
          return c.json({ error: error.message }, error.status, headers);
        }
        // A refusal of the bot API's own, as the app would answer it (a chat it cannot reach).
        if (error instanceof ClientError) {
          return c.json({ error: error.message }, clientErrorStatus(error.kind) as 404, {
            "cache-control": "no-store",
          });
        }
        // The app's own answer: its message for the caller's mistakes, a plain one for outages.
        if (error instanceof ORPCError && error.status !== 500) {
          const message = error.status < 500 ? error.message : "Try again later";
          return c.json({ error: message }, error.status as 400, { "cache-control": "no-store" });
        }
        throw error;
      }
    };

  const json = (c: Context, value: unknown, status: 200 | 202 = 200) =>
    c.json(value, status, { "cache-control": "no-store" });

  return { holdStream, botFor, chatFor, stream, route, json };
}
