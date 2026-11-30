import type { AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { usageLimitCall, usageLimitFromHeaders, usageLimitOf } from "./dozo-usage-limit.js";

const now = Date.UTC(2026, 10, 20, 12);
const HOUR = 60 * 60_000;
const headers = (values: Record<string, string>) => new Headers(values);

describe("usageLimitFromHeaders", () => {
  it("reads a reset hours away from retry-after, in seconds or as a date", () => {
    expect(usageLimitFromHeaders(429, headers({ "retry-after": "7200" }), now)).toEqual({
      resetsAt: now + 2 * HOUR,
    });
    const at = new Date(now + 3 * HOUR);
    expect(usageLimitFromHeaders(429, headers({ "retry-after": at.toUTCString() }), now)).toEqual({
      resetsAt: at.getTime(),
    });
  });

  it("reads an epoch reset, and the standard ratelimit-reset in seconds", () => {
    const epoch = Math.floor((now + 5 * HOUR) / 1000);
    expect(
      usageLimitFromHeaders(429, headers({ "x-ratelimit-reset": String(epoch) }), now),
    ).toEqual({ resetsAt: epoch * 1000 });
    expect(usageLimitFromHeaders(429, headers({ "ratelimit-reset": "18000" }), now)).toEqual({
      resetsAt: now + 5 * HOUR,
    });
  });

  it("is nothing for a short window, another status, or a value that is no time", () => {
    expect(usageLimitFromHeaders(429, headers({ "retry-after": "30" }), now)).toBeUndefined();
    expect(usageLimitFromHeaders(503, headers({ "retry-after": "7200" }), now)).toBeUndefined();
    expect(usageLimitFromHeaders(429, headers({ "retry-after": "soon" }), now)).toBeUndefined();
    expect(usageLimitFromHeaders(429, headers({}), now)).toBeUndefined();
  });

  it("takes only a whole number of seconds or an HTTP date, never a loose date", () => {
    for (const value of ["3600.5", "2027", "Wed 2030", "7200s"])
      expect(usageLimitFromHeaders(429, headers({ "retry-after": value }), now)).toBeUndefined();
  });
});

describe("usageLimitCall", () => {
  it("ends with an error the caller can read when the call's own stream breaks", async () => {
    const broken = {
      // biome-ignore lint/correctness/useYield: a stream that breaks before its first event
      async *[Symbol.asyncIterator]() {
        throw new Error("socket closed");
      },
    } as unknown as AssistantMessageEventStream;
    const relayed = usageLimitCall().stream(broken);
    const events: Array<{ type: string }> = [];
    for await (const event of relayed) events.push(event);
    expect(events.map((event) => event.type)).toEqual(["error"]);
    expect(await relayed.result()).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: expect.stringContaining("socket closed"),
    });
  });

  it("names the call's model when its stream breaks mid-reply, and a thrown value that is no error", async () => {
    const partial = {
      role: "assistant",
      content: [],
      api: "openai-completions",
      provider: "provider-a",
      model: "model-1",
    };
    const midway = {
      async *[Symbol.asyncIterator]() {
        yield { type: "start", partial };
        throw "closed";
      },
    } as unknown as AssistantMessageEventStream;
    const relayed = usageLimitCall().stream(midway);
    for await (const _ of relayed);
    expect(await relayed.result()).toMatchObject({
      provider: "provider-a",
      model: "model-1",
      errorMessage: "closed",
    });
  });

  it("keeps with the call's error the limit a refused response's headers named, and nothing else", async () => {
    const respond = (status: number, headers: Record<string, string> = {}) =>
      vi.fn(async () => new Response("{}", { status, headers }));
    const failed = async (fetch: typeof globalThis.fetch) => {
      const call = usageLimitCall();
      await call.observe(fetch)("https://models.invalid/v1");
      const inner = createAssistantMessageEventStream();
      const error = { role: "assistant", stopReason: "error", errorMessage: "429" } as never;
      inner.push({ type: "error", reason: "error", error });
      inner.end();
      for await (const _ of call.stream(inner));
      return usageLimitOf(error);
    };
    expect(await failed(respond(429, { "retry-after": "7200" }))).toMatchObject({
      resetsAt: expect.any(Number),
    });
    expect(await failed(respond(429))).toBeUndefined();
    expect(await failed(respond(200))).toBeUndefined();
  });
});
