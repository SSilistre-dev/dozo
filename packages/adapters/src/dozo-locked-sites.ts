import type { AdapterContext } from "@rakazo/adapter-kit";

/**
 * Sites the page browser must take no step on, sent with one call to the bot's computer. Its page
 * browser looks before each step and stops there (anchored rules on rakazo-page-browser), so a page
 * that moves while a call runs is covered too. Only site names are sent.
 */
const locked = new WeakMap<AdapterContext, readonly string[]>();

/** The context for one call that must leave these sites alone. */
export function lockSites(context: AdapterContext, sites: readonly string[]): AdapterContext {
  const own = { ...context };
  locked.set(own, sites);
  return own;
}

/** The request as the computer gets it, naming the sites its context locked. */
export function withLockedSites<T extends object>(request: T, context: AdapterContext): T {
  const sites = locked.get(context);
  return sites?.length ? { ...request, lockedSites: sites } : request;
}
