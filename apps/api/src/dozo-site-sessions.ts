import { randomUUID } from "node:crypto";
import type { BrowserSites } from "@rakazo/adapters";
import {
  acquireComputerExecutionLease,
  cookieSite,
  endSiteSessions,
  forgetSignIns,
  groupSiteSessions,
  hasSiteSessions,
  listSiteSessions,
  openSiteInBrowser,
  readBrowserSites,
  recordedSignIns,
  recordSignIns,
  releaseComputerExecutionLease,
  toComputerRef,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { recordAuditEvent } from "@rakazo/db";
import {
  assertNotAnotherPersonsControl,
  getComputerBot,
  holdsControlWithRight,
  mayChangeComputer,
  releaseComputerControl,
  takeComputerControl,
  waitingTakeoverRun,
} from "./computers/computer-control.js";
import { pairedBrowserOptions, pairedBrowserRoutes } from "./dozo-paired-sign-in.js";
import type { RouterContext } from "./routes/context.js";
import { computerContext } from "./routes/shared.js";

/**
 * The sites a bot's browser holds cookies for: list them, end one or all, and open one to sign in
 * to with control. Sessions stay on the bot's computer; only site names and times come here.
 * Only a person who may control the computer can use its sessions. On a private bot each
 * person reaches only their own computer.
 */
export function dozoSiteSessionsRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;

  /** The caller's running computer with the bot that can show its sessions, or nothing. */
  async function computerOf(actor: Actor, botId: string) {
    const bot = await getComputerBot(deps, actor, botId);
    const computer = bot.computer;
    if (!computer?.providerRef || computer.state !== "running" || !hasSiteSessions(computer.kind))
      return null;
    if (!(await mayChangeComputer(deps.prisma, actor, bot)))
      throw new ClientError("FORBIDDEN", "You can't take control of this computer.");
    return { bot, computer, ref: toComputerRef(computer) };
  }

  /**
   * Work on the bot's browser while its run cannot use the computer: the bot's own execution
   * lease, as a reset takes it, so the script never starts a browser on the profile beside the
   * bot's. Refused with "Computer is busy" while the bot is working.
   */
  async function whileBotIdle<T>(
    actor: Actor,
    computer: { id: string; scope: string; userId: string; memberBotId?: string | null },
    botId: string,
    work: () => Promise<T>,
  ) {
    // A bot waiting for someone on its screen keeps its lease but cannot act until answered:
    // that is the moment people sign in for it, so it is not "busy".
    const lease = (await waitingTakeoverRun(deps, actor.spaceId, botId, computer))
      ? null
      : await acquireComputerExecutionLease(deps.prisma, {
          computerId: computer.id,
          runId: `site-sessions:${randomUUID()}`,
          botId,
        });
    try {
      return await work();
    } finally {
      await releaseComputerExecutionLease(deps.prisma, lease);
    }
  }

  /** A site on record that no longer has a cookie is not signed in to, so it stops asking. */
  async function forgetEnded(
    found: { bot: { id: string }; computer: { id: string } },
    browser: BrowserSites,
  ) {
    const place = { computerId: found.computer.id, botId: found.bot.id };
    const known = new Set(browser.hosts.map(({ host }) => cookieSite(host)));
    const recorded = await recordedSignIns(deps.prisma, place);
    await forgetSignIns(
      deps.prisma,
      place,
      recorded.filter((site) => !known.has(site)),
    );
  }

  return {
    dozoSiteSessions: {
      ...pairedBrowserRoutes(ctx),
      list: authed.dozoSiteSessions.list.handler(async ({ context, input }) => {
        const found = await computerOf(context.actor, input.botId);
        if (!found) return { sites: [] };
        const browser = await readBrowserSites(
          deps.sandbox,
          found.ref,
          found.bot.id,
          computerContext(context.actor, found.bot.id, "site-sessions.list"),
        );
        const sites = groupSiteSessions(browser);
        await forgetEnded(found, browser);
        return {
          ...(await pairedBrowserOptions(ctx.deps, context, found.bot)),
          sites: sites.map(({ site, since, lastUsedAt }) => ({
            site,
            since: since === null ? null : new Date(since).toISOString(),
            lastUsedAt: lastUsedAt === null ? null : new Date(lastUsedAt).toISOString(),
          })),
        };
      }),

      signOut: authed.dozoSiteSessions.signOut.handler(async ({ context, input }) => {
        const found = await computerOf(context.actor, input.botId);
        if (!found) throw new ClientError("CONFLICT", "Start the computer first.");
        assertNotAnotherPersonsControl(found.computer, context.actor);
        const adapterContext = computerContext(context.actor, found.bot.id, "site-sessions.end");
        // Recorded as each part is gone, so a part that fails later never hides them.
        const place = { computerId: found.computer.id, botId: found.bot.id };
        const record = async (ended: { site: string }[]) => {
          await forgetSignIns(
            deps.prisma,
            place,
            ended.map(({ site }) => site),
          );
          for (const { site } of ended) {
            await recordAuditEvent({
              action: "computer.site.session_ended",
              actor: { type: "user", id: context.actor.userId },
              spaceId: context.actor.spaceId,
              target: { type: "bot", id: found.bot.id, label: found.bot.name },
              metadata: { site },
            });
          }
        };
        await whileBotIdle(context.actor, found.computer, found.bot.id, async () => {
          // Signing out of everything means every site with cookies, trackers and sites only
          // ever loaded inside other pages included, not only the listed ones.
          const sites = await listSiteSessions(
            deps.sandbox,
            found.ref,
            found.bot.id,
            adapterContext,
            {
              everySite: !input.site,
            },
          );
          const chosen = input.site ? sites.filter(({ site }) => site === input.site) : sites;
          if (input.site && !chosen.length)
            throw new ClientError("NOT_FOUND", "Not signed in there.");
          await endSiteSessions(
            deps.sandbox,
            found.ref,
            found.bot.id,
            chosen,
            adapterContext,
            record,
          );
        });
        return { ok: true as const };
      }),

      signIn: authed.dozoSiteSessions.signIn.handler(async ({ context, input }) => {
        const found = await computerOf(context.actor, input.botId);
        if (!found) throw new ClientError("CONFLICT", "Start the computer first.");
        const heldBefore = await holdsControlWithRight(deps, context.actor, found.bot);
        return whileBotIdle(context.actor, found.computer, found.bot.id, async () => {
          // The same checks as Take control: refused while someone else is using the screen.
          const lease = await takeComputerControl(deps, context.actor, found.bot.id);
          try {
            await openSiteInBrowser(
              deps.sandbox,
              found.ref,
              found.bot.id,
              input.url,
              computerContext(context.actor, found.bot.id, "site-sessions.open"),
            );
            // From here the bot asks before it works there, before control is even handed back.
            const site = cookieSite(new URL(input.url).hostname);
            await recordSignIns(
              deps.prisma,
              { computerId: found.computer.id, botId: found.bot.id },
              context.actor.userId,
              site ? [site] : [],
            );
          } catch (error) {
            // Nothing opened: control this call took goes back; control held before stays.
            if (!heldBefore) {
              const bot = await getComputerBot(deps, context.actor, found.bot.id);
              if (bot.computer)
                await releaseComputerControl(
                  deps,
                  context.actor,
                  bot.computer,
                  bot.id,
                  "released",
                  lease.leaseId,
                );
            }
            throw error;
          }
          return lease;
        });
      }),
    },
  };
}
