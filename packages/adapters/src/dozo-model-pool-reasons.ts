/** Telling that a model call failed because the connection ran out, and when it opens again. */

import {
  isModelCredentialRejected,
  isRetryableProviderUnavailable,
  isTransientModelError,
} from "@rakazo/adapter-kit";
import { providerQuotaResetAt } from "@rakazo/contracts";
import type { PoolCooldownReason } from "@rakazo/core";
import { usageLimitOf } from "./dozo-usage-limit.js";

/** Words or a status with which a provider says the account's quota or credit is spent. */
const SPENT =
  /insufficient_quota|exceeded your current quota|quota (?:exceeded|exhausted)|usage limit|credit balance|insufficient (?:funds|balance|credits?)|out of (?:budget|credits?)|add more credits|\b40[023]\b/i;

/**
 * Whether a failure means the connection ran out: its quota or credit is spent, or its key was
 * refused. A short rate limit, an overload or a dropped connection is not: those retry as before.
 * A limit that does not say it is spent, and gives no reset hours away, counts as short, unless the
 * provider reported it as a usage limit in a structured form (dozo-usage-limit.ts).
 */
export function connectionOutReason(error: {
  errorMessage?: string;
}): PoolCooldownReason | undefined {
  if (isModelCredentialRejected(error)) return "rejected";
  // The provider said so in its structured form: a limit, whatever the words or the status.
  if (usageLimitOf(error)) return "exhausted";
  if (!isRetryableProviderUnavailable(error) || isTransientModelError(error)) return undefined;
  const text = error.errorMessage ?? "";
  return providerQuotaResetAt(text) !== undefined || SPENT.test(text) ? "exhausted" : undefined;
}

/** "Try again in ~90 min." or "in 2 hours": how a subscription's window says when it resets. */
const TRY_AGAIN_IN = /\btry again in ~?\s*(\d+(?:\.\d+)?)\s*(min|minutes?|hours?|hrs?|h|days?)\b/i;
const UNIT_MS: Record<string, number> = { m: 60_000, h: 60 * 60_000, d: 24 * 60 * 60_000 };

/**
 * When a connection that ran out opens again, as the provider says it: its reset headers, else the
 * time a subscription's usage window names in words. Nothing when it says neither.
 */
export function poolResetAt(text: string, now = Date.now()): number | undefined {
  const fromHeaders = providerQuotaResetAt(text, now);
  if (fromHeaders !== undefined) return fromHeaders;
  const match = TRY_AGAIN_IN.exec(text);
  if (!match) return undefined;
  return now + Number(match[1]) * (UNIT_MS[(match[2] ?? "m").charAt(0).toLowerCase()] ?? 0);
}

/** When a connection that ran out opens again: its structured limit's reset, else its words'. */
export function outResetAt(error: { errorMessage?: string }, now = Date.now()): number | undefined {
  return usageLimitOf(error)?.resetsAt ?? poolResetAt(error.errorMessage ?? "", now);
}
