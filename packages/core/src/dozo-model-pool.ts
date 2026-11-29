/**
 * A pool is one person's own connections to the same provider that stand in for each other. When
 * one runs out of quota or credit, or its key is refused, the run moves to the next and the one that
 * ran out rests until it resets. It is a handover, not a way around rate limits: a run stays on one
 * connection and never spreads its calls across them.
 */

/** How long a connection rests when the provider gave no reset time. */
export const POOL_COOLDOWN_DEFAULT_MS = 60 * 60_000;
/** A reset further away than this is held to it, so a misread date cannot shut a connection for good. */
export const POOL_COOLDOWN_MAX_MS = 7 * 24 * 60 * 60_000;

/** Why a connection rests: its quota or credit ran out, or the provider refused its key. */
export type PoolCooldownReason = "exhausted" | "rejected";

export interface PoolMember {
  id: string;
  /** When its last rest ends or ended, in epoch milliseconds; absent when it never rested. */
  resetsAt?: number;
}

export interface PoolOrder {
  /** Connections to run on, the first one first. */
  order: string[];
  /** Set when every connection rests: the earliest moment one opens again. */
  opensAt?: number;
}

/**
 * The order a run tries a pool in. `members` come in the order they were added; `preferred` is the
 * connection the person chose. The chosen one goes first while it is open, then the other open ones
 * in the order they were added; a resting one is left out until its reset passes. When every one
 * rests, all are returned, the one that opens first first, with that moment as `opensAt`.
 */
export function poolOrder(input: {
  members: readonly PoolMember[];
  preferred: string;
  now: number;
}): PoolOrder {
  const resting = (member: PoolMember): member is Required<PoolMember> =>
    member.resetsAt !== undefined && member.resetsAt > input.now;
  const open = input.members.filter((member) => !resting(member));
  if (open.length) {
    const preferred = open.filter((member) => member.id === input.preferred);
    const others = open.filter((member) => member.id !== input.preferred);
    return { order: [...preferred, ...others].map((member) => member.id) };
  }
  const byReset = input.members.filter(resting).sort((a, b) => a.resetsAt - b.resetsAt);
  return { order: byReset.map((member) => member.id), opensAt: byReset[0]?.resetsAt };
}

/**
 * How long a refused key rests the first time: one refusal may be the provider's mistake. One
 * refused again soon after rests twice as long each time, up to the maximum (the store's rule).
 */
export const POOL_REFUSED_COOLDOWN_MS = 5 * 60_000;

/**
 * When a connection that just ran out opens again: the provider's reset, else the default rest,
 * or for a refused key the short first rest.
 */
export function poolCooldownUntil(
  now: number,
  providerResetAt?: number,
  reason: PoolCooldownReason = "exhausted",
): number {
  if (providerResetAt === undefined || providerResetAt <= now)
    return now + (reason === "rejected" ? POOL_REFUSED_COOLDOWN_MS : POOL_COOLDOWN_DEFAULT_MS);
  return Math.min(providerResetAt, now + POOL_COOLDOWN_MAX_MS);
}

/** The first wait for an account whose provider named no reset; each later one waits longer. */
export const ACCOUNT_WAIT_FIRST_MS = 15 * 60_000;
/** The longest single wait for an account whose provider named no reset. */
export const ACCOUNT_WAIT_LONGEST_MS = 4 * 60 * 60_000;
/** Past its reset, so the provider has opened the account when the run tries again. */
export const ACCOUNT_WAIT_MARGIN_MS = 60_000;

/**
 * When a run every one of whose accounts ran out tries again: a minute after the first reset a
 * provider named, or, when one named none, after a wait that starts at a quarter of an hour and
 * grows with the time already waited (15, 15, 30, 60 minutes and so on, at most four hours).
 * Nothing when that would be more than seven days after `since`, when the run began waiting: it
 * then fails as before. `resets` holds one entry per account that ran out, its reset if named.
 */
export function accountWaitUntil(input: {
  now: number;
  since: number;
  resets: readonly (number | undefined)[];
}): { wakeAt: number; known: boolean } | undefined {
  const { now, since, resets } = input;
  if (!resets.length) return undefined;
  const known = resets.filter((reset): reset is number => reset !== undefined && reset > now);
  const guess =
    known.length < resets.length
      ? now + Math.min(ACCOUNT_WAIT_LONGEST_MS, Math.max(ACCOUNT_WAIT_FIRST_MS, now - since))
      : Number.POSITIVE_INFINITY;
  const firstReset = known.length
    ? Math.min(...known) + ACCOUNT_WAIT_MARGIN_MS
    : Number.POSITIVE_INFINITY;
  const wakeAt = Math.min(guess, firstReset);
  if (wakeAt > since + POOL_COOLDOWN_MAX_MS) return undefined;
  return { wakeAt, known: wakeAt === firstReset };
}
