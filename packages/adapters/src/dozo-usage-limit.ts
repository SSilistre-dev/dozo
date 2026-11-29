import type { AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { providerQuotaResetAt } from "@rakazo/contracts";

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
      // A date form of retry-after.
      if (!/^\d+$/.test(value)) {
        const at = Date.parse(value);
        return Number.isFinite(at) ? `retry-after: ${Math.ceil((at - now) / 1000)}` : undefined;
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
    stream: (inner) => {
      const outer = createAssistantMessageEventStream();
      void (async () => {
        for await (const event of inner) {
          if (event.type === "error" && seen) markUsageLimit(event.error, seen);
          outer.push(event);
        }
        outer.end();
      })();
      return outer;
    },
  };
}
