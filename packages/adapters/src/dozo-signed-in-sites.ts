import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";

/**
 * The sites people are signed in to in a bot's browser on its computer, and what they allowed the
 * bot to do there. Names only, never a cookie or any other value. dozo-signed-in-gate.ts asks by
 * these. Off unless the server sets DOZO_SITE_SIGN_INS=on: nothing is then stored or asked.
 */
export function signedInSitesOn(setting = process.env.DOZO_SITE_SIGN_INS): boolean {
  return setting === "on";
}

/** One bot's browser profile on one computer. */
export interface SignInPlace {
  computerId: string;
  botId: string;
}

/** What an answer allows: working on the site's pages, or running commands beside it. */
export type SignedInAllowed = "page" | "command";

/** Whose run it is and where; `runId` is "" where an answer holds for the chat. */
export interface SignInAsker {
  userId: string;
  threadId: string;
  runId: string;
}

export interface HeldSite {
  /** The registrable domain. */
  site: string;
  /** The run's own member signed in there. */
  mine: boolean;
  page: boolean;
  command: boolean;
}

/** Sites this person signed in to, or opened to sign in to, in the bot's browser. */
export async function recordSignIns(
  prisma: PrismaClient,
  place: SignInPlace,
  userId: string,
  sites: readonly string[],
): Promise<void> {
  if (!signedInSitesOn() || !sites.length) return;
  await runAsSystem("record the sites a person signed in to", async () => {
    for (const site of new Set(sites))
      await prisma.$executeRaw`
        INSERT INTO dozo_site_sign_ins (id, "computerId", "botId", "userId", site)
        VALUES (${randomUUID()}, ${place.computerId}, ${place.botId}, ${userId}, ${site})
        ON CONFLICT DO NOTHING`;
  });
}

/** These sites were signed out of in the bot's browser: each is asked about again next time. */
export async function forgetSignIns(
  prisma: PrismaClient,
  place: SignInPlace,
  sites: readonly string[],
): Promise<void> {
  if (!signedInSitesOn() || !sites.length) return;
  await runAsSystem("forget the sites a browser was signed out of", async () => {
    await prisma.$executeRaw`
      DELETE FROM dozo_site_sign_ins
      WHERE "computerId" = ${place.computerId} AND "botId" = ${place.botId}
        AND site = ANY(${[...sites]}::text[])`;
    await prisma.$executeRaw`
      DELETE FROM dozo_site_sign_in_answers
      WHERE "botId" = ${place.botId} AND site = ANY(${[...sites]}::text[])`;
  });
}

/** The sites on record for the bot's browser there. */
export async function recordedSignIns(prisma: PrismaClient, place: SignInPlace): Promise<string[]> {
  if (!signedInSitesOn()) return [];
  const rows = await runAsSystem(
    "read the sites a browser is signed in to",
    () =>
      prisma.$queryRaw<{ site: string }[]>`
      SELECT DISTINCT site FROM dozo_site_sign_ins
      WHERE "computerId" = ${place.computerId} AND "botId" = ${place.botId}`,
  );
  return rows.map((row) => row.site);
}

/** Each site someone is signed in to there, with what this run's member allowed. */
export async function heldSites(
  prisma: PrismaClient,
  place: SignInPlace,
  asker: SignInAsker,
): Promise<HeldSite[]> {
  return runAsSystem(
    "read the sites a run's browser is signed in to",
    () =>
      prisma.$queryRaw<HeldSite[]>`
      WITH held AS (
        SELECT site, BOOL_OR("userId" IS NOT DISTINCT FROM ${asker.userId}) AS mine
        FROM dozo_site_sign_ins
        WHERE "computerId" = ${place.computerId} AND "botId" = ${place.botId}
        GROUP BY site
      ), answers AS (
        SELECT site, allowed FROM dozo_site_sign_in_answers
        WHERE "botId" = ${place.botId} AND "threadId" = ${asker.threadId}
          AND "userId" = ${asker.userId} AND "runId" = ${asker.runId}
      )
      SELECT site, mine,
        mine AND EXISTS (SELECT 1 FROM answers a WHERE a.site = held.site AND a.allowed = 'page')
          AS page,
        mine AND EXISTS (SELECT 1 FROM answers a WHERE a.site = held.site AND a.allowed = 'command')
          AS command
      FROM held ORDER BY site`,
  );
}

/** The run's member allowed this on these sites. */
export async function allowSignedIn(
  prisma: PrismaClient,
  botId: string,
  asker: SignInAsker,
  allowed: SignedInAllowed,
  sites: readonly string[],
): Promise<void> {
  await runAsSystem("record what a person allowed where they are signed in", async () => {
    for (const site of sites)
      await prisma.$executeRaw`
        INSERT INTO dozo_site_sign_in_answers
          ("botId", "threadId", "userId", site, allowed, "runId")
        VALUES (${botId}, ${asker.threadId}, ${asker.userId}, ${site}, ${allowed}, ${asker.runId})
        ON CONFLICT DO NOTHING`;
  });
}

/** The one of these sites an address is on, by registrable domain and everything under it. */
export function siteAmong<T extends { site: string }>(
  url: string | undefined,
  sites: readonly T[],
): T | undefined {
  // A page's own source, or a file it made, is that site's page too.
  const address = url?.replace(/^(?:view-source:|blob:|filesystem:)+/i, "") ?? "";
  if (!URL.canParse(address)) return undefined;
  const host = new URL(address).hostname.toLowerCase().replace(/\.$/, "");
  return sites.find(({ site }) => host === site || host.endsWith(`.${site}`));
}
