import { randomUUID } from "node:crypto";
import { isStopMessage } from "@rakazo/adapters";
import type { ThreadMessage } from "@rakazo/contracts";
import { IsoDate, THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { dozoTokenNonce } from "@rakazo/core";
import type { Hono } from "hono";
import * as z from "zod";
import { dozoApiChats } from "./dozo-api-chats.js";
import {
  ApiError,
  dozoBotApiHelpers,
  EVENT_STREAM_HEADERS,
  IdParam,
} from "./dozo-bot-api-request.js";
import type { DozoBotApiDeps } from "./dozo-bot-api-setup.js";
import {
  DOZO_BOT_API_SENDS_PER_MINUTE,
  DOZO_BOT_API_TOKEN_SENDS_PER_MINUTE,
} from "./dozo-bot-api-setup.js";
import { DOZO_SETTLED_RUN_STATUSES, sseFrame } from "./dozo-bot-api-stream.js";
import { messageBody } from "./dozo-chat-markdown.js";
import { readBoundedBody } from "./http/http-body.js";

export type { DozoBotApiClient, DozoBotApiContext, DozoBotApiDeps } from "./dozo-bot-api-setup.js";
export {
  DOZO_BOT_API_ADDRESS_PER_MINUTE,
  DOZO_BOT_API_REQUESTS_PER_MINUTE,
  DOZO_BOT_API_SENDS_PER_MINUTE,
  DOZO_BOT_API_STREAMS_PER_TOKEN,
  DOZO_BOT_API_TOKEN_SENDS_PER_MINUTE,
  dozoBotApiDeps,
  dozoRouterConnector,
} from "./dozo-bot-api-setup.js";

export const DOZO_BOT_API_PREFIX = "/api/v1/dozo";

const MAX_BODY_BYTES = 256 * 1024;

const Cursor = z.coerce.number().int().min(-1);
const SendBody = z.object({ text: z.string().trim().min(1).max(THREAD_MESSAGE_TEXT_MAX_LENGTH) });
/** Fields a client might take for the chat: it is named in the query, never in the body. */
const BODY_CHAT_FIELDS = ["chat", "chatId", "chat_id"];
const ExportQuery = z.object({
  since: IsoDate.optional(),
  timeZone: z.string().max(64).optional(),
});

/** A message as the API shows it: its Markdown text, never the cards that carry secrets. */
function apiMessage(message: ThreadMessage) {
  const text = messageBody(message);
  if (!text) return null;
  return {
    id: message.id,
    seq: message.seq,
    role: message.role,
    ...(message.botId ? { botId: message.botId } : {}),
    ...(message.author ? { author: message.author.name } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
    createdAt: message.createdAt,
    text,
  };
}

/**
 * The bot API under /api/v1/dozo: list the bots, send one a message and follow the reply as
 * server-sent events, read the chat, and export it. Every call carries a personal access token as
 * a bearer and runs the app's own procedures as its member, in its Space, so access, approvals
 * and limits are the app's. A token reaches only the bots its member made, as the MCP endpoint
 * does, never another member's bot in a shared Space; one limited to one bot sees only that bot. A call reaches the
 * bot's main chat, or with `?chat=` one of its open extra chats (dozo-api-chats.ts). OpenAPI:
 * dozo/api/openapi.yaml.
 */
export function mountDozoBotApi(app: Hono, deps: DozoBotApiDeps) {
  const { holdStream, botFor, chatFor, stream, route, json } = dozoBotApiHelpers(deps);

  app.get(
    `${DOZO_BOT_API_PREFIX}/bots`,
    route(async (c, found) => {
      const [bots, own] = await Promise.all([found.client.bots.list(), deps.ownBots(found)]);
      return json(c, {
        bots: bots
          .filter((bot) => own.has(bot.id) && (!found.botId || bot.id === found.botId))
          .map((bot) => ({ id: bot.id, name: bot.name })),
      });
    }),
  );

  app.get(
    `${DOZO_BOT_API_PREFIX}/bots/:botId/chats`,
    route(async (c, found) => {
      const botId = await botFor(found, c);
      return json(c, { chats: await dozoApiChats(found.client, botId) });
    }),
  );

  app.post(
    `${DOZO_BOT_API_PREFIX}/bots/:botId/messages`,
    route(async (c, found) => {
      const botId = await botFor(found, c);
      // JSON only: a page on another site cannot send that without asking the browser first.
      if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json"))
        throw new ApiError(415, "Send JSON");
      const raw = await readBoundedBody(c.req.raw, MAX_BODY_BYTES);
      if (raw === null) throw new ApiError(413, "Message is too large");
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        throw new ApiError(400, "Body is not JSON");
      }
      const body = SendBody.safeParse(parsedJson);
      if (!body.success) throw new ApiError(400, "Give the message as text");
      // A chat named in the body would be dropped and the message sent to the main chat.
      if (BODY_CHAT_FIELDS.some((field) => Object.hasOwn(parsedJson as object, field)))
        throw new ApiError(400, "Name the chat in the query: ?chat=");
      const target = await chatFor(found, c, botId);
      // In the app a stop word stops every run in the chat, the owner's too; a token may not.
      if (isStopMessage({ text: body.data.text })) throw new ApiError(400, "Stop a run in the app");
      if (
        !(await deps.take(`sends:token:${found.tokenId}`, DOZO_BOT_API_TOKEN_SENDS_PER_MINUTE)) ||
        !(await deps.take(`sends:${found.actor.userId}`, DOZO_BOT_API_SENDS_PER_MINUTE))
      )
        throw new ApiError(429, "Too many messages");
      const key = c.req.header("idempotency-key")?.trim();
      if (key && key.length > 190) throw new ApiError(400, "Idempotency-Key is too long");
      // The stream's place is taken before the send, so a refused stream never sent anything.
      const streaming = c.req.header("accept")?.includes("text/event-stream") === true;
      const release = streaming ? holdStream(found.tokenId) : undefined;
      let started: { runId: string; seq: number };
      try {
        const { runId, seq } = await found.client.threads.send({
          ...target,
          text: body.data.text,
          // Always marked as sent with a token (the run gate reads it); a retried request with
          // the same key is the same message, not a second one.
          clientNonce: dozoTokenNonce(key || randomUUID()),
        });
        // Only a message to people alone starts no run, and a token always names a bot.
        if (!runId) throw new Error("A message to a bot started no run");
        started = { runId, seq };
      } catch (error) {
        release?.();
        throw error;
      }
      if (!release) return json(c, started, 202);
      return stream(c, found, {
        target,
        runId: started.runId,
        cursor: started.seq,
        first: [{ id: started.seq, event: "run", data: started }],
        release,
      });
    }),
  );

  app.get(
    `${DOZO_BOT_API_PREFIX}/bots/:botId/runs/:runId/events`,
    route(async (c, found) => {
      const botId = await botFor(found, c);
      const runId = IdParam.safeParse(c.req.param("runId"));
      const after = c.req.header("last-event-id") ?? c.req.query("after");
      const cursor = after === undefined ? undefined : Cursor.safeParse(after);
      if (!runId.success || cursor?.success === false)
        throw new ApiError(400, "Give a run id and a whole number for after");
      const target = await chatFor(found, c, botId);
      const head = await found.client.threads.head(target);
      const status = await deps.runStatus(found.actor, head.threadId, runId.data);
      if (!status) throw new ApiError(404, "Run not found");
      const settled = DOZO_SETTLED_RUN_STATUSES.has(status);
      // A settled run with nothing after the client's place has only its status to say, so a
      // client that reconnects after the last frame is answered at once instead of held open.
      if (settled && (cursor === undefined || cursor.data >= head.cursor))
        return new Response(sseFrame({ event: "status", data: { status } }), {
          headers: EVENT_STREAM_HEADERS,
        });
      return stream(c, found, {
        target,
        runId: runId.data,
        cursor: cursor?.data ?? head.cursor,
        // The events up to now are replayed, then the stream ends with the run's status.
        ...(settled ? { settled: { status, headSeq: head.cursor } } : {}),
      });
    }),
  );

  app.get(
    `${DOZO_BOT_API_PREFIX}/bots/:botId/messages`,
    route(async (c, found) => {
      const botId = await botFor(found, c);
      const before = c.req.query("before");
      const cursor = before === undefined ? undefined : Cursor.safeParse(before);
      if (cursor?.success === false || (cursor?.data ?? 0) < 0)
        throw new ApiError(400, "before must be a whole number");
      const target = await chatFor(found, c, botId);
      const page = await found.client.threads.messages({ ...target, before: cursor?.data });
      return json(c, {
        messages: page.messages.flatMap((message) => apiMessage(message) ?? []),
        before: page.olderCursor ?? null,
      });
    }),
  );

  app.get(
    `${DOZO_BOT_API_PREFIX}/bots/:botId/export`,
    route(async (c, found) => {
      const botId = await botFor(found, c);
      const query = ExportQuery.safeParse(c.req.query());
      if (!query.success) throw new ApiError(400, "since must be an ISO date");
      const target = await chatFor(found, c, botId);
      return json(c, await found.client.dozoChatExport.markdown({ ...target, ...query.data }));
    }),
  );
}
