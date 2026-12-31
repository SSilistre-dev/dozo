import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { ResponseTooLargeError } from "@rakazo/core";
import type { ChatInstance, Message } from "chat";
import { parseMarkdown } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordApiError, DozoDiscordAdapter } from "./dozo-discord-adapter.js";
import type { DiscordGatewayOptions } from "./dozo-discord-gateway.js";

const BOT_ID = "100000000000000001";
const TOKEN = "fake-discord-token";
const CHANNEL = "300000000000000001";
const DM = `discord:@me:${CHANNEL}`;
const API = "https://discord.com/api/v10";
const FORWARD = "forward" as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function discordMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: "200000000000000001",
    channel_id: CHANNEL,
    author: { id: "400000000000000001", username: "person", global_name: "A Person" },
    content: "hello",
    timestamp: "2026-01-01T00:00:00.000Z",
    type: 0,
    mentions: [],
    attachments: [],
    ...overrides,
  };
}

/** A receiving adapter on a fake gateway; each processing attempt throws the next of `failures`. */
async function receivingAdapter(failures: unknown[] = [], knowsItself = true) {
  let onDispatch: DiscordGatewayOptions["onDispatch"] | undefined;
  const gateways = { opened: 0, stopped: 0 };
  const adapter = new DozoDiscordAdapter({
    botToken: TOKEN,
    receive: true,
    gateway: (options) => {
      gateways.opened += 1;
      onDispatch = options.onDispatch;
      return {
        start: () => undefined,
        stop: async () => {
          gateways.stopped += 1;
        },
      };
    },
  });
  const processed: { threadId: string; message: Message; options?: unknown }[] = [];
  const chat = {
    processMessage: async (
      _adapter: unknown,
      threadId: string,
      message: Message,
      options?: unknown,
    ) => {
      processed.push({ threadId, message, options });
      if (failures.length > 0) throw failures.shift();
    },
  } as unknown as ChatInstance;
  await adapter.initialize(chat);
  const dispatch = (type: string, data: unknown) => onDispatch!(type, data);
  await dispatch("READY", knowsItself ? { user: { id: BOT_ID, username: "dozo-test" } } : {});
  return { adapter, chat, dispatch, processed, gateways };
}

/** An adapter whose REST calls go to `respond`, recording each request. */
function restAdapter(
  respond: (url: string) => Response = () => Response.json({}),
  apiBaseUrl?: string,
) {
  const requests: { url: string; init: RequestInit }[] = [];
  const adapter = new DozoDiscordAdapter({
    botToken: TOKEN,
    receive: false,
    apiBaseUrl,
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return respond(String(url));
    },
  });
  const jsonBody = (index = 0) => JSON.parse(String(requests[index]!.init.body));
  return { adapter, requests, jsonBody };
}

describe("Discord inbound", () => {
  it("delivers a DM on a direct thread", async () => {
    const { adapter, dispatch, processed } = await receivingAdapter();

    await dispatch("MESSAGE_CREATE", discordMessage());

    expect(processed.map(({ threadId }) => threadId)).toEqual([DM]);
    expect(adapter.isDM(DM)).toBe(true);
    expect(processed[0]!.message.text).toBe("hello");
    expect(adapter.userName).toBe("dozo-test");
    expect(adapter.botUserId).toBe(BOT_ID);
  });

  it("takes a guild message only when it mentions the bot, without the bot's mention", async () => {
    const { dispatch, processed } = await receivingAdapter();
    const guild = { guild_id: "500000000000000001" };

    await dispatch("MESSAGE_CREATE", discordMessage({ ...guild, content: "" }));
    await dispatch(
      "MESSAGE_CREATE",
      discordMessage({
        ...guild,
        id: "200000000000000002",
        content: `<@${BOT_ID}> link ABC123 for <@400000000000000009>`,
        mentions: [{ id: BOT_ID, username: "dozo-test" }],
      }),
    );

    expect(processed).toHaveLength(1);
    expect(processed[0]!.threadId).toBe(`discord:500000000000000001:${CHANNEL}`);
    expect(processed[0]!.message.text).toBe("link ABC123 for <@400000000000000009>");
    expect(processed[0]!.message.isMention).toBe(true);
  });

  it.each([
    ["another bot", { author: { id: "400000000000000002", username: "other", bot: true } }],
    ["itself", { author: { id: BOT_ID, username: "dozo" } }],
    ["a webhook", { webhook_id: "600000000000000001" }],
    ["a system notice", { type: 7 }],
  ])("drops a message from %s", async (_from, overrides) => {
    const { dispatch, processed } = await receivingAdapter();

    await dispatch("MESSAGE_CREATE", discordMessage(overrides));

    expect(processed).toEqual([]);
  });

  it("ignores other dispatches and still takes DMs before it knows its own id", async () => {
    const { adapter, dispatch, processed } = await receivingAdapter([], false);

    await dispatch("TYPING_START", { channel_id: CHANNEL });
    await dispatch("MESSAGE_CREATE", discordMessage());

    expect(processed).toHaveLength(1);
    expect(adapter.botUserId).toBeUndefined();
    expect(adapter.userName).toBe("bot");
  });

  it("retries a message whose processing failed, past the SDK's dedupe", async () => {
    vi.useFakeTimers();
    const { dispatch, processed } = await receivingAdapter([new Error("sink down")]);

    await dispatch("MESSAGE_CREATE", discordMessage());
    expect(processed).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(processed.map(({ options }) => options)).toEqual([undefined, { deduplicate: false }]);
  });

  it("gives up after three retries", async () => {
    vi.useFakeTimers();
    const { dispatch, processed } = await receivingAdapter(["a", "b", "c", "d"]);

    await dispatch("MESSAGE_CREATE", discordMessage());
    await vi.advanceTimersByTimeAsync(5_000 + 30_000 + 120_000);
    await vi.advanceTimersByTimeAsync(600_000);

    expect(processed).toHaveLength(4);
  });

  it("stops retrying and closes the gateway when it stops receiving", async () => {
    vi.useFakeTimers();
    const failure = new Error("sink down");
    const { adapter, dispatch, processed, gateways } = await receivingAdapter([failure, failure]);

    await dispatch("MESSAGE_CREATE", discordMessage());
    await adapter.stopPolling();
    await dispatch("MESSAGE_CREATE", discordMessage({ id: "200000000000000002" }));
    await vi.advanceTimersByTimeAsync(600_000);

    expect(processed).toHaveLength(2);
    expect(gateways).toEqual({ opened: 1, stopped: 1 });
  });

  it("opens one gateway per start and only when receiving", async () => {
    const { adapter, chat, gateways } = await receivingAdapter();

    await adapter.initialize(chat);
    expect(gateways.opened).toBe(1);
    await adapter.disconnect();
    await adapter.initialize(chat);
    expect(gateways).toEqual({ opened: 2, stopped: 1 });

    const openGateway = vi.fn();
    await new DozoDiscordAdapter({
      botToken: TOKEN,
      receive: false,
      gateway: openGateway,
    }).initialize(chat);
    expect(openGateway).not.toHaveBeenCalled();
  });

  it("opens the real gateway when none is given", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ message: "401: Unauthorized" }, { status: 401 }),
    );
    vi.stubGlobal("fetch", fetch);
    const adapter = new DozoDiscordAdapter({ botToken: TOKEN, receive: true });

    await adapter.initialize({} as ChatInstance);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await adapter.stopPolling();

    expect(fetch.mock.calls[0]![0]).toBe(`${API}/gateway/bot`);
  });

  it("maps file types and downloads files without the bot token", async () => {
    const missing = new Response("not found", { status: 404, headers: { "Retry-After": "2" } });
    const cancel = vi.spyOn(missing.body!, "cancel");
    const { adapter, requests } = restAdapter((url) =>
      url.endsWith("/ok") ? new Response("bytes") : missing,
    );
    const file = (content_type: string | undefined, name: string) => ({
      filename: name,
      url: `https://cdn.example/${name}`,
      content_type,
      size: 5,
    });

    const message = adapter.parseMessage(
      discordMessage({
        guild_id: "500000000000000001",
        author: { id: "400000000000000001", username: "person", global_name: null },
        edited_timestamp: "2026-01-01T00:01:00.000Z",
        attachments: [
          file("image/png", "ok"),
          file("video/mp4", "v"),
          file("audio/ogg", "a"),
          file("application/pdf", "d"),
          file(undefined, "missing"),
        ],
      }) as unknown as Parameters<DozoDiscordAdapter["parseMessage"]>[0],
    );

    expect(message.threadId).toBe(`discord:500000000000000001:${CHANNEL}`);
    expect(message.author.fullName).toBe("person");
    expect(message.metadata.edited).toBe(true);
    expect(message.attachments.map(({ type }) => type)).toEqual([
      "image",
      "video",
      "audio",
      "file",
      "file",
    ]);
    expect(String(await message.attachments[0]!.fetchData!())).toBe("bytes");
    await expect(message.attachments[4]!.fetchData!()).rejects.toMatchObject({
      name: "DiscordApiError",
      status: 404,
      retryAfter: 2,
      message: "Discord file download failed (404)",
    });
    expect(cancel).toHaveBeenCalledOnce();
    for (const { init } of requests) {
      expect([...new Headers(init.headers)]).toEqual([]);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("keeps binary downloads intact and refuses oversized CDN responses before reading", async () => {
    const bytes = Buffer.from([0, 255, 128, 3]);
    const oversized = new Response(bytes, {
      headers: { "Content-Length": String(ATTACHMENT_MAX_BYTES + 1) },
    });
    const cancel = vi.spyOn(oversized.body!, "cancel");
    const { adapter } = restAdapter((url) =>
      url.endsWith("/large") ? oversized : new Response(bytes),
    );
    const { attachments } = adapter.parseMessage(
      discordMessage({
        attachments: ["small", "large"].map((name) => ({
          filename: name,
          url: `https://cdn.example/${name}`,
        })),
      }),
    );
    expect(await attachments[0]!.fetchData!()).toEqual(bytes);
    await expect(attachments[1]!.fetchData!()).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("Discord sends", () => {
  it("never lets a reply ping anyone", async () => {
    const { adapter, requests, jsonBody } = restAdapter(() =>
      Response.json(discordMessage({ id: "200000000000000009" })),
    );

    const sent = await adapter.postMessage(DM, { markdown: "@everyone **done**" });

    expect(sent).toMatchObject({ id: "200000000000000009", threadId: DM });
    expect(requests[0]!.url).toBe(`${API}/channels/${CHANNEL}/messages`);
    const { init } = requests[0]!;
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bot ${TOKEN}`);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("user-agent")).toMatch(/^DiscordBot /);
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(jsonBody()).toEqual({ content: "@everyone **done**", allowed_mentions: { parse: [] } });
  });

  it.each([
    ["plain text", "hi", "hi"],
    ["an AST", { ast: parseMarkdown("**bold** text") }, "**bold** text"],
  ])("sends %s as message content", async (_kind, message, content) => {
    const { adapter, jsonBody } = restAdapter(() => Response.json(discordMessage()));

    await adapter.postMessage(DM, message);

    expect(jsonBody().content).toBe(content);
  });

  it("uploads attachments and files as multipart with the payload alongside", async () => {
    const { adapter, requests } = restAdapter(() => Response.json(discordMessage()));

    await adapter.postMessage(DM, {
      markdown: "here",
      attachments: [
        { type: "image", data: Buffer.from("png"), name: "a.png", mimeType: "image/png" },
        { type: "image", url: "https://example.com/only-a-link.png" },
        { type: "file", data: Buffer.from("x") },
      ],
      files: [
        { data: new Blob(["b"], { type: "text/plain" }), filename: "b.txt" },
        { data: new ArrayBuffer(2), filename: "c.bin", mimeType: "application/octet-stream" },
      ],
    });

    const form = requests[0]!.init.body as FormData;
    const file = (index: number) => form.get(`files[${index}]`) as Blob & { name: string };
    expect(new Headers(requests[0]!.init.headers).has("content-type")).toBe(false);
    expect(requests[0]!.init.redirect).toBe("error");
    expect(JSON.parse(String(form.get("payload_json")))).toEqual({
      content: "here",
      allowed_mentions: { parse: [] },
    });
    expect([0, 1, 2, 3].map((index) => [file(index).name, file(index).type])).toEqual([
      ["a.png", "image/png"],
      ["file", ""],
      ["b.txt", "text/plain"],
      ["c.bin", "application/octet-stream"],
    ]);
    expect(await file(0).text()).toBe("png");
    expect(form.get("files[4]")).toBeNull();
  });

  it("edits, deletes, reacts and types on the message's channel", async () => {
    const { adapter, requests, jsonBody } = restAdapter((url) =>
      url.endsWith("/messages/200000000000000001")
        ? Response.json(discordMessage())
        : new Response(null, { status: 204 }),
    );

    const edited = await adapter.editMessage(DM, "200000000000000001", "new text");
    await adapter.deleteMessage(DM, "200000000000000001");
    await adapter.addReaction(DM, "200000000000000001", "eyes");
    await adapter.removeReaction(DM, "200000000000000001", "eyes");
    await adapter.startTyping(DM);

    const message = `${API}/channels/${CHANNEL}/messages/200000000000000001`;
    expect(edited).toMatchObject({ id: "200000000000000001", threadId: DM });
    expect(jsonBody()).toEqual({ content: "new text", allowed_mentions: { parse: [] } });
    expect(requests.map(({ url, init }) => [init.method, url])).toEqual([
      ["PATCH", message],
      ["DELETE", message],
      ["PUT", `${message}/reactions/%F0%9F%91%80/@me`],
      ["DELETE", `${message}/reactions/%F0%9F%91%80/@me`],
      ["POST", `${API}/channels/${CHANNEL}/typing`],
    ]);
  });

  it("uses the global fetch when none is given", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null));
    vi.stubGlobal("fetch", fetch);

    await new DozoDiscordAdapter({ botToken: TOKEN, receive: false }).startTyping(DM);

    expect(fetch.mock.calls[0]![0]).toBe(`${API}/channels/${CHANNEL}/typing`);
  });

  it.each([
    [
      "a rate limit with its wait in the body",
      Response.json(
        { message: "You are being rate limited.", retry_after: 1.5 },
        { status: 429, headers: { "Retry-After": "3" } },
      ),
      {
        status: 429,
        retryAfter: 1.5,
        message: "Discord API error 429: You are being rate limited.",
      },
    ],
    [
      "a Discord error code with its wait in the header",
      Response.json(
        { code: 50013, message: "Missing Permissions" },
        { status: 403, headers: { "Retry-After": "3" } },
      ),
      {
        status: 403,
        code: 50013,
        retryAfter: 3,
        message: "Discord API error 403: Missing Permissions",
      },
    ],
    [
      "a body that is not JSON",
      new Response("<html>bad gateway</html>", { status: 502 }),
      { status: 502, code: undefined, retryAfter: undefined, message: "Discord API error 502" },
    ],
    [
      "a refusal echoing the credential",
      Response.json({ code: 50013, message: `rejected Bot ${TOKEN}` }, { status: 403 }),
      { status: 403, code: 50013, message: "Discord API error 403" },
    ],
  ])("reports %s without the token", async (_case, response, expected) => {
    const { adapter } = restAdapter(() => response);

    const error: unknown = await adapter.postMessage(DM, "hi").then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(DiscordApiError);
    expect(error).toMatchObject(expected);
    expect((error as DiscordApiError).message).not.toContain(TOKEN);
  });

  it("keeps the HTTP refusal and wait when Discord's error body exceeds the limit", async () => {
    const response = new Response("private details", {
      status: 403,
      headers: { "Retry-After": "5", "Content-Length": "1000001" },
    });
    const cancel = vi.spyOn(response.body!, "cancel");
    const { adapter } = restAdapter(() => response);
    await expect(adapter.postMessage(DM, "hi")).rejects.toMatchObject({
      name: "DiscordApiError",
      status: 403,
      retryAfter: 5,
      message: "Discord API error 403",
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("bounds channel responses and treats malformed success payloads as unnamed", async () => {
    const large = restAdapter(() => new Response("x".repeat(1_000_001)));
    await expect(large.adapter.fetchChannelName(DM)).rejects.toBeInstanceOf(ResponseTooLargeError);
    const malformed = restAdapter(() => new Response("not JSON"));
    expect(await malformed.adapter.fetchChannelName(DM)).toBeNull();
  });
});

describe("Discord conversations", () => {
  it("encodes thread ids and refuses ones that are not Discord's", () => {
    const { adapter } = restAdapter();

    expect(adapter.encodeThreadId({ guildId: "@me", channelId: CHANNEL })).toBe(DM);
    expect(adapter.isDM(`discord:500000000000000001:${CHANNEL}`)).toBe(false);
    expect(adapter.channelIdFromThreadId(DM)).toBe(DM);
    for (const invalid of ["slack:@me:1", "discord:@me", "discord::1", "discord:@me:1:2"]) {
      expect(() => adapter.decodeThreadId(invalid)).toThrow("Invalid Discord thread ID");
    }
  });

  it("answers webhooks with 404 and renders Markdown as Markdown", async () => {
    const { adapter } = restAdapter();

    expect((await adapter.handleWebhook()).status).toBe(404);
    expect(adapter.renderFormatted(parseMarkdown("# Title"))).toBe("# Title");
    expect(await adapter.fetchThread(DM)).toEqual({
      id: DM,
      channelId: DM,
      isDM: true,
      metadata: {},
    });
  });

  it.each([
    ["a full recent page", { limit: 2 }, "limit=2", ["2", "1"], "1"],
    ["older messages", { cursor: "5" }, "limit=50&before=5", ["1"], undefined],
    ["the oldest messages", { direction: FORWARD, limit: 1 }, "limit=1&after=0", ["2"], "2"],
    [
      "newer messages",
      { direction: FORWARD, cursor: "1", limit: 500 },
      "limit=100&after=1",
      ["2", "1"],
      undefined,
    ],
  ])("fetches %s oldest first", async (_case, options, query, newestFirst, nextCursor) => {
    const page = newestFirst.map((id) => discordMessage({ id }));
    const { adapter, requests } = restAdapter(() => Response.json(page));

    const result = await adapter.fetchMessages(DM, options);

    expect(requests[0]!.url).toBe(`${API}/channels/${CHANNEL}/messages?${query}`);
    expect(result.messages.map(({ id }) => id)).toEqual([...newestFirst].reverse());
    expect(result.nextCursor).toBe(nextCursor);
  });

  it("returns an empty page without a cursor", async () => {
    const { adapter } = restAdapter(() => Response.json([]));

    expect(await adapter.fetchMessages(DM)).toEqual({ messages: [] });
  });

  it("opens a DM with a person, and fails clearly when Discord names no channel", async () => {
    const opened = restAdapter(() => Response.json({ id: "700000000000000001" }));
    const empty = restAdapter(() => new Response(""));

    expect(await opened.adapter.openDM("400000000000000001")).toBe(
      "discord:@me:700000000000000001",
    );
    expect(opened.jsonBody()).toEqual({ recipient_id: "400000000000000001" });
    await expect(empty.adapter.openDM("400000000000000001")).rejects.toMatchObject({ status: 502 });
  });

  it.each([
    ["its name", Response.json({ name: "general" }), "general"],
    ["no name", Response.json({ type: 1 }), null],
    ["no body", new Response(""), null],
  ])("looks up a channel with %s", async (_case, response, name) => {
    const { adapter, requests } = restAdapter(() => response, "https://discord.test/api");

    expect(await adapter.fetchChannelName(`discord:500000000000000001:${CHANNEL}`)).toBe(name);
    expect(requests[0]!.url).toBe(`https://discord.test/api/channels/${CHANNEL}`);
  });
});

describe("Discord link address", () => {
  it("publishes the token's own bot name and reuses it for a while", async () => {
    const { adapter, requests } = restAdapter(() =>
      Response.json({ id: BOT_ID, username: " dozo-test " }),
    );

    expect(await adapter.resolveLinkAddress()).toBe("@dozo-test");
    expect(await adapter.resolveLinkAddress()).toBe("@dozo-test");

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`${API}/users/@me`);
    expect(adapter.verifiedLinkAddress).toBe("@dozo-test");
    expect(adapter.userName).toBe("dozo-test");
    expect(adapter.botUserId).toBe(BOT_ID);
  });

  it("publishes nothing when Discord names no bot", async () => {
    const { adapter } = restAdapter(() => new Response(""));

    expect(await adapter.resolveLinkAddress()).toBeUndefined();
  });

  it("fails without the token, keeps no address, and waits before asking again", async () => {
    const { adapter, requests } = restAdapter(() =>
      Response.json({ message: "401: Unauthorized" }, { status: 401 }),
    );

    const error = await adapter.resolveLinkAddress().then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );

    expect(error?.message).toBe("Messaging link address unavailable");
    expect(error?.message).not.toContain(TOKEN);
    expect(adapter.verifiedLinkAddress).toBeUndefined();
    expect(await adapter.resolveLinkAddress()).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it("asks nothing once the caller has given up", async () => {
    const { adapter, requests } = restAdapter();

    await expect(adapter.resolveLinkAddress(AbortSignal.abort())).rejects.toThrow();
    expect(requests).toEqual([]);
  });
});
