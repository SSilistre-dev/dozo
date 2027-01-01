import { hostSite } from "@rakazo/core/egress";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { USER_COMPUTER_SHELL_TOOL } from "./computers/host/user-computer-tools.js";
import { BROWSER_SIGN_IN_TOOL } from "./dozo-browser-sign-in.tool-definition.js";
import type { DeclaredUserDevice } from "./dozo-device-capabilities.js";
import { deviceHasPasswords, deviceOffers } from "./dozo-device-capabilities.js";
import { runCameByToken } from "./dozo-token-run.js";
import { chosenBrowser, directBrowserRun, hasBrowserChoice } from "./dozo-user-browser-choice.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { isRunTainted } from "./runs/assembly/run-context.js";
import { isSubagentToolExecution } from "./runs/lifecycle/run-effects.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";
import { PAGE_BROWSER_TOOL_NAMES } from "./runs/tools/run-tool-selection.js";

/**
 * Where the page tools go and what they ask, for the bot's own browser on the user's computer
 * (dozo-user-browser.ts runs them). Consents are kept per bot and computer: the browser at all
 * (site "") and each site acted on, by registrable domain.
 */
export type Route = {
  owner: string;
  deviceId: string;
  chosen: boolean;
  /** The computer fills the logins linked to its password manager (dozo-device-fill.ts). */
  passwords: boolean;
  devices: NonNullable<RunContext["deps"]["userDevices"]>;
};

/** A selected browser that cannot be reached is a refusal, never a request for another one. */
export async function userBrowserRoute(
  ctx: RunContext,
  approvedDevice?: unknown,
): Promise<Route | false | undefined> {
  const selected = await chosenBrowser(ctx.deps.prisma, ctx);
  if (selected === false || (approvedDevice !== undefined && selected !== approvedDevice))
    return false;
  const owner = ctx.source.userComputerOwner;
  const devices = ctx.deps.userDevices;
  if (!owner || !devices || ctx.tools.disabled.has(USER_COMPUTER_SHELL_TOOL))
    return selected ? false : undefined;
  if (!selected && ctx.computer.graphical) return undefined;
  if (selected && !(await directBrowserRun(ctx))) return false;
  const device = (await bestEffort(
    "find the user's computer for its browser",
    selected ? devices.connected(owner, selected) : devices.connected(owner),
  )) as DeclaredUserDevice | null | undefined;
  if (!device || (selected && device.deviceId !== selected) || !deviceOffers(device).browser)
    return selected ? false : undefined;
  return {
    owner,
    devices,
    deviceId: device.deviceId,
    chosen: Boolean(selected),
    passwords: deviceHasPasswords(device),
  };
}

/** The tools of the bot's own browser on the user's computer: the page tools and the sign-in. */
export function isUserBrowserTool(name: string): boolean {
  return PAGE_BROWSER_TOOL_NAMES.has(name) || name === BROWSER_SIGN_IN_TOOL;
}

/** Whether this call goes to the user's own browser, and so through its approval. */
export async function routesToUserBrowser(ctx: RunContext, name: string): Promise<boolean> {
  return (
    isUserBrowserTool(name) &&
    (hasBrowserChoice(ctx) || (await userBrowserRoute(ctx)) !== undefined)
  );
}

/**
 * A replay may carry a previous destination even after the person removed the selection.
 * Check before a payment probe could provision the cloud computer for a different page.
 */
export async function checkBrowserCall(
  ctx: RunContext,
  { name, args, executionId, nextApprovedTool, approvedEffectKey }: ToolRequest,
): Promise<"denied" | "unreadable" | "selected" | undefined> {
  if (!isUserBrowserTool(name)) return undefined;
  const device = await chosenBrowser(ctx.deps.prisma, ctx);
  const replay = nextApprovedTool === name || Boolean(approvedEffectKey);
  if (device === false || (replay && args[APPROVED_DEVICE] !== device)) return "denied";
  if (!replay && args[APPROVED_DEVICE] !== undefined) return "denied";
  if (!device) return undefined;
  if (
    !ctx.deps.userDevices ||
    ctx.tools.disabled.has(name) ||
    ctx.tools.disabled.has(USER_COMPUTER_SHELL_TOOL) ||
    name === "browser_run" ||
    isSubagentToolExecution(executionId) ||
    !(await directBrowserRun(ctx))
  )
    return "denied";
  return devicePaymentRefusal(name, args) ?? "selected";
}

/** A cloud purchase probe cannot vouch for a click in the user's browser. */
function devicePaymentRefusal(name: string, args: Record<string, unknown>) {
  if (name !== "browser_act") return undefined;
  if (args.purchaseApproval !== undefined || args.cardApproval !== undefined) return "denied";
  for (const step of Array.isArray(args.actions) ? args.actions : []) {
    const kind = String(step?.kind);
    if (kind === "fill_card" || kind === "fill_pay_token") return "denied";
    // A click or text edit is checked against its exact node in the paired browser.
    // A key might submit a different form, with no node to verify.
    if (kind === "press") return "unreadable";
  }
  return undefined;
}

/** The site an action on the current page acts on: its registrable domain, or "" when unknown. */
export function pageSite(pageUrl: string | undefined): string {
  if (!pageUrl || !URL.canParse(pageUrl)) return "";
  const url = new URL(pageUrl);
  return /^https?:$/.test(url.protocol) ? (hostSite(url.hostname) ?? "") : "";
}

/**
 * What a call asks the person, kept for its card and its handler: the browser at all, and the
 * site it opens, reads or acts on (by registrable domain; "" for a page whose site is unknown).
 */
export interface UserBrowserAsk {
  /** The computer it asked about, so the call runs there or not at all. */
  deviceId: string;
  browser: boolean;
  site: string;
  /** What the call does there: its consent is for that alone. */
  verb: "open" | "read" | "act" | "signin";
  /** That is not allowed in this thread yet (or the site is unknown), so the card names it. */
  newSite: boolean;
  /** Opening a page or acting on it does not by itself allow returning its contents. */
  canRead: boolean;
}
const asks = new WeakMap<Record<string, unknown>, UserBrowserAsk>();

export function userBrowserAsk(args: Record<string, unknown>): UserBrowserAsk | undefined {
  return asks.get(args);
}

/** The key under which a call's effect keeps the site its card named (`approvedSite`). */
export const APPROVED_SITE = "approvedSite";
export const APPROVED_DEVICE = "approvedBrowserDevice";

/** What this bot may do with its browser on this computer in this thread. */
async function consents(prisma: PrismaClient, botId: string, deviceId: string, threadId: string) {
  const rows = await runAsSystem(
    "read a bot's browser consents",
    () =>
      prisma.$queryRaw<{ site: string }[]>`
      SELECT site FROM dozo_browser_consents
      WHERE "botId" = ${botId} AND "deviceId" = ${deviceId} AND "threadId" = ${threadId}`,
  );
  return new Set(rows.map((row) => row.site));
}

/**
 * Forgets everything this bot was allowed with its browser on this computer, in every thread: the
 * person cleared that browser, so each use and site is asked again.
 */
export async function forgetConsents(prisma: PrismaClient, botId: string, deviceId: string) {
  await runAsSystem(
    "forget a bot's browser consents",
    () =>
      prisma.$executeRaw`
      DELETE FROM dozo_browser_consents WHERE "botId" = ${botId} AND "deviceId" = ${deviceId}`,
  );
}

/**
 * Whether the person cleared the bot's browser on that computer, as far as it said: a "yes" holds
 * even when the stream fails after it. With `forgotten`, it tells the computer that the bot's
 * consents there are gone, which alone lets its browser start again. A computer that cannot say
 * counts as not cleared: its consents stay, as they would have without the question, and its
 * browser stays unstarted until it is asked again.
 */
async function clearedThere(ctx: RunContext, route: Route, forgotten = false): Promise<boolean> {
  const request = route.devices.request<{ cleared?: unknown }>(
    route.owner,
    {
      method: "pageBrowserCleared",
      botId: ctx.bot.id,
      runId: ctx.runId,
      ...(forgotten ? { forgotten: true } : {}),
    },
    ctx.context.signal,
    route.deviceId,
  );
  let cleared = false;
  try {
    for await (const value of request) cleared ||= value.cleared === true;
  } catch {
    // What it said before failing stands.
  }
  return cleared;
}

export async function recordConsent(
  prisma: PrismaClient,
  key: { botId: string; deviceId: string; threadId: string },
  site: string,
) {
  await runAsSystem(
    "record a bot's browser consent",
    () =>
      prisma.$executeRaw`
      INSERT INTO dozo_browser_consents ("botId", "deviceId", "threadId", site)
      VALUES (${key.botId}, ${key.deviceId}, ${key.threadId}, ${site})
      ON CONFLICT DO NOTHING`,
  );
}

/** What a call does on its site, as its consent and its card name it. */
export function browserVerb(name: string): "open" | "read" | "act" | "signin" {
  if (name === "browser_navigate") return "open";
  if (name === "browser_snapshot") return "read";
  if (name === BROWSER_SIGN_IN_TOOL) return "signin";
  return "act";
}

/**
 * The approval of a tool of the user's own browser, in every approval mode. A block or a run a
 * token's message reached refuses it. Each thread asks again: the bot's first use of the browser
 * there, and the first time it opens, reads, acts on or signs in to each site, each of those on its
 * own, so allowing a look at a site allows no action there. Once content from outside has entered
 * the run (a page it read, a fetched text), opening another site than the one the browser shows
 * asks every time: a page that steers the bot cannot send it, or what it read, elsewhere unseen.
 * The site comes from the address it opens, or from the browser itself for what it shows (the
 * person may have moved it); a page whose site cannot be told is asked about, a blank one is not.
 * The card's site is kept with the call (`APPROVED_SITE`), so a resumed call runs only on it.
 */
export async function userBrowserGate(
  ctx: RunContext,
  blocked: boolean,
  name: string,
  args: Record<string, unknown>,
): Promise<"deny" | "allow" | "ask"> {
  // A script reaches every site and tab of the browser at once, so no site's consent covers it.
  if (
    blocked ||
    name === "browser_run" ||
    ctx.tools.disabled.has(name) ||
    (await runCameByToken(ctx))
  )
    return "deny";
  const route = await userBrowserRoute(ctx, args[APPROVED_DEVICE]);
  if (route === false) return "deny";
  if (!route) return "ask";
  if (route.chosen && devicePaymentRefusal(name, args)) return "deny";
  // Asked first, in every thread. The consents go first, then the computer is told, so a step
  // that fails leaves it cleared and the next question forgets them again.
  if (await clearedThere(ctx, route)) {
    await forgetConsents(ctx.deps.prisma, ctx.bot.id, route.deviceId);
    await clearedThere(ctx, route, true);
  }
  const allowed = await consents(ctx.deps.prisma, ctx.bot.id, route.deviceId, ctx.thread.id);
  const browser = !allowed.has("");
  const verb = browserVerb(name);
  // Before the browser is allowed it is not started, so what it shows is a blank page.
  const shown = browser ? "about:blank" : await currentUrl(ctx, route);
  const named = verb === "open" || verb === "signin";
  const site = named
    ? pageSite(verb === "open" ? String(args.url ?? "") : `https://${String(args.site ?? "")}/`)
    : pageSite(shown);
  const blank = shown === "about:blank";
  if (route.chosen && !site && !(verb === "read" && blank)) return "deny";
  let newSite = site ? !allowed.has(`${verb}:${site}`) : !(verb === "read" && blank);
  if (verb === "open" && !newSite && site !== pageSite(shown) && (await isRunTainted(ctx)))
    newSite = true;
  // A sign-in holds every bot's commands on that computer while the person answers: each one asks.
  if (verb === "signin" || (route.chosen && args.loginApproval !== undefined)) newSite = true;
  const canRead =
    !route.chosen || Boolean(site && (verb === "read" || allowed.has(`read:${site}`)));
  const ask: UserBrowserAsk = { deviceId: route.deviceId, browser, site, verb, newSite, canRead };
  if (route.chosen) {
    if (args[APPROVED_DEVICE] !== undefined && args[APPROVED_SITE] !== site) return "deny";
    args[APPROVED_DEVICE] = route.deviceId;
  }
  asks.set(args, ask);
  args[APPROVED_SITE] = site;
  return browser || newSite ? "ask" : "allow";
}

/** The address the bot's browser shows, or undefined when it cannot tell. */
async function currentUrl(ctx: RunContext, route: Route): Promise<string | undefined> {
  const request = route.devices.request<{ result?: { currentIndex?: number; entries?: unknown } }>(
    route.owner,
    {
      method: "pageBrowser",
      botId: ctx.bot.id,
      botName: ctx.bot.name,
      runId: ctx.runId,
      command: { method: "Page.getNavigationHistory" },
    },
    ctx.context.signal,
    route.deviceId,
  );
  let answer: { result?: { currentIndex?: number; entries?: unknown } } | undefined;
  try {
    for await (const value of request) answer = value;
  } catch {
    // A browser that cannot answer leaves the site unknown, which asks.
    return undefined;
  }
  const entries = Array.isArray(answer?.result?.entries) ? answer.result.entries : [];
  const entry = entries[Number(answer?.result?.currentIndex)] as { url?: unknown } | undefined;
  return typeof entry?.url === "string" ? entry.url : undefined;
}
