import { describe, expect, it } from "vitest";
import { usageLimitFromHeaders } from "./dozo-usage-limit.js";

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
});
