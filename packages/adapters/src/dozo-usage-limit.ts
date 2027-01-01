import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { providerQuotaResetAt } from "@rakazo/contracts";
import { errorMessage } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";

/**
 * A usage limit a provider reported in a structured form, kept with the error a model call ended
 * with, so the model pool reads it before the error's words (dozo-model-pool.ts). A provider's own
 * form (a command-line tool's limit event) is read in its driver; the standard response headers
 * are read here. `resetsAt` is when the account opens again, in epoch milliseconds, when it said.
 */
export interface UsageLimitSignal {
  resetsAt?: number;
}

const signals = new WeakMap<object, UsageLimitSignal>();

/** An HTTP date as a header carries it, such as `Wed, 21 Oct 2026 07:28:00 GMT`. */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** Keeps `signal` with the error message object a call ended with. */
export function markUsageLimit(error: object, signal: UsageLimitSignal): void {
  signals.set(error, signal);
}

/** The structured usage limit kept with this error, if any. */
export function usageLimitOf(error: object): UsageLimitSignal | undefined {
  return signals.get(error);
}

/**
 * A refused response's standard headers as a usage limit: a 429 whose `retry-after`,
 * `x-ratelimit-reset` or `ratelimit-reset` puts the reset over an hour away is a quota to wait
 * out, not a short window. Anything else is nothing.
 */
export function usageLimitFromHeaders(
  status: number,
  headers: Headers,
  now = Date.now(),
): UsageLimitSignal | undefined {
  if (status !== 429) return undefined;
  const named = ["retry-after", "x-ratelimit-reset", "ratelimit-reset"]
    .map((name) => {
      const value = headers.get(name)?.trim();
      if (!value) return undefined;
      if (!/^\d+$/.test(value)) {
        // Only retry-after's HTTP date: a loose date would read "3600.5" as a year.
        if (name !== "retry-after" || !HTTP_DATE.test(value)) return undefined;
        return `retry-after: ${Math.ceil((Date.parse(value) - now) / 1000)}`;
      }
      return name === "x-ratelimit-reset" ? `${name}: ${value}` : `retry-after: ${value}`;
    })
    .filter((line): line is string => line !== undefined);
  for (const line of named) {
    const resetsAt = providerQuotaResetAt(line, now);
    if (resetsAt !== undefined) return { resetsAt };
  }
  return undefined;
}

/**
 * One model call's view of the usage limit its refused response's headers name: `observe` wraps the
 * call's fetch to note it, and `stream` keeps it with the error the call ends with.
 */
export function usageLimitCall(): {
  observe: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
  stream: (inner: AssistantMessageEventStream) => AssistantMessageEventStream;
} {
  let seen: UsageLimitSignal | undefined;
  return {
    observe:
      (fetch) =>
      async (...args) => {
        const response = await fetch(...args);
        if (!response.ok) seen = usageLimitFromHeaders(response.status, response.headers) ?? seen;
        return response;
      },
    stream: (inner) =>
      relayModelStream(inner, (event) => {
        if (event.type === "error" && seen) markUsageLimit(event.error, seen);
      }),
  };
}

/**
 * A model call's events passed on, each seen by `see` first. The stream it returns always ends:
 * when the call's own stream breaks, with a failed call's error event, as a dropped call does.
 */
export function relayModelStream(
  inner: AssistantMessageEventStream,
  see: (event: AssistantMessageEvent) => void,
): AssistantMessageEventStream {
  const outer = createAssistantMessageEventStream();
  void (async () => {
    let last: AssistantMessageEvent | undefined;
    try {
      for await (const event of inner) {
        last = event;
        see(event);
        outer.push(event);
      }
    } catch (error) {
      getLogger().warn("model.stream.broken", { error });
      // The caller waits for the call's result: it ends as a failed call, which it can read.
      const failure = brokenCall(last, error);
      see(failure);
      outer.push(failure);
    } finally {
      outer.end();
    }
  })();
  return outer;
}

/** The error event a call ends with when its stream broke after `last`, or before any event. */
function brokenCall(
  last: AssistantMessageEvent | undefined,
  error: unknown,
): AssistantMessageEvent {
  // A stream breaks mid-reply, after its start and deltas, which carry the call's model.
  const seen = last && "partial" in last ? last.partial : undefined;
  const failed: AssistantMessage = {
    role: "assistant",
    content: [],
    api: seen?.api ?? "unknown",
    provider: seen?.provider ?? "unknown",
    model: seen?.model ?? "unknown",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: errorMessage(error),
    timestamp: Date.now(),
  };
  return { type: "error", reason: "error", error: failed };
}
