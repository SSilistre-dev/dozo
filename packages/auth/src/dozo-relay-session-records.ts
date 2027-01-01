import { randomUUID } from "node:crypto";
import type { RelaySessionRefusal } from "@rakazo/contracts";
import { MESSAGING_EMAIL_SUFFIX } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { advisoryLock, dozoRelaySessionLock } from "@rakazo/db";

// The phone sessions' records: which channel got a session, when the user last signed out on the
// computer, and ending a phone's session. The rules inside Better Auth are in `dozo-relay-session.ts`.

/** The user agent a phone's session is stored under: tells it from the computer's own sessions. */
export const RELAY_SESSION_USER_AGENT = "dozo-relay-phone";
const RECORD_PREFIX = "dozo-relay-session:";
/** When the user last signed out on the computer: a phone session made since does not survive. */
const SIGNED_OUT_PREFIX = "dozo-relay-signed-out:";
/** A computer session counts as signed in only if it was used this recently. */
export const RECENT_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/** The record that a channel had its session stays as long as the database does. */
const RECORD_EXPIRES = new Date("9999-12-31T00:00:00Z");

export type RelaySessionPrisma = Pick<
  PrismaClient,
  "user" | "session" | "verification" | "$transaction"
>;

/**
 * The auth instance's server-only endpoint that makes a phone's session (below), so the session
 * passes the same checks every sign-in does.
 */
export type RelaySessionAuth = {
  api: {
    dozoRelaySessionCreate(input: {
      query: { userId: string };
    }): Promise<{ id: string; token: string }>;
  };
};

export type RelaySessionResult = { token: string } | { refused: RelaySessionRefusal };

type ChannelRecord = { userId: string; sessionId?: string; revoked?: boolean };

const humans = { NOT: { email: { endsWith: MESSAGING_EMAIL_SUFFIX } } };

/**
 * Whether the user has a session on the computer that is still valid and was used in the last
 * 30 days: any session not a phone's, in any browser on this computer (the server answers only
 * there). The user's approval on the computer, checked by the agent, is the real gate; this keeps
 * a long-abandoned sign-in from being enough.
 */
export function computerSignedIn(prisma: Pick<PrismaClient, "session">, userId: string, now: Date) {
  return prisma.session.count({
    where: {
      userId,
      expiresAt: { gt: now },
      updatedAt: { gt: new Date(now.getTime() - RECENT_SESSION_MS) },
      OR: [{ userAgent: null }, { userAgent: { not: RELAY_SESSION_USER_AGENT } }],
    },
  });
}

/** A channel's record under its lock, so a session's id and a revocation never miss each other. */
function withRecord<T>(
  prisma: Pick<PrismaClient, "$transaction">,
  identifier: string,
  work: (tx: Pick<PrismaClient, "verification">) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await advisoryLock(tx, dozoRelaySessionLock(identifier));
    return work(tx);
  });
}

/**
 * A session for the phone on `channel`, as this server's one account, or why there is none. The
 * channel is claimed under a lock first, so two requests for it never both get one.
 */
export async function issueRelaySession(
  deps: { prisma: RelaySessionPrisma; auth: RelaySessionAuth; now?: () => Date },
  channel: string,
): Promise<RelaySessionResult> {
  const { prisma } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const started = Date.now();
  const users = await prisma.user.findMany({ where: humans, select: { id: true }, take: 2 });
  if (users.length > 1) return { refused: "one-account" };
  const userId = users[0]?.id;
  if (!userId) return { refused: "sign-in-on-computer" };
  if ((await computerSignedIn(prisma, userId, now)) === 0) {
    return { refused: "sign-in-on-computer" };
  }

  const identifier = `${RECORD_PREFIX}${channel}`;
  const claimed = await withRecord(prisma, identifier, async (tx) => {
    if (await tx.verification.findFirst({ where: { identifier }, select: { id: true } })) {
      return null;
    }
    const record = await tx.verification.create({
      data: {
        id: randomUUID(),
        identifier,
        value: JSON.stringify({ userId }),
        expiresAt: RECORD_EXPIRES,
      },
      select: { id: true },
    });
    return record.id;
  });
  if (!claimed) return { refused: "used" };

  const session = await deps.auth.api.dozoRelaySessionCreate({ query: { userId } });
  // A sign-out on the computer while the session was made marked the record revoked; from here on
  // a sign-out finds the session by the record. Either way none is missed.
  const kept = await withRecord(prisma, identifier, async (tx) => {
    const record = await tx.verification.findFirst({
      where: { id: claimed },
      select: { value: true },
    });
    if (!record || recordOf(record.value)?.revoked) return false;
    await tx.verification.update({
      where: { id: claimed },
      data: { value: JSON.stringify({ userId, sessionId: session.id } satisfies ChannelRecord) },
    });
    return true;
  });
  // A sign-out from any session on the computer since this request began counts too, even one
  // that came before the channel was claimed and left another computer session signed in.
  const signedOut = await prisma.verification.findFirst({
    where: { identifier: `${SIGNED_OUT_PREFIX}${userId}` },
    select: { value: true },
  });
  const signedOutSince = Number(signedOut?.value ?? 0) >= started;
  if (!kept || signedOutSince || (await computerSignedIn(prisma, userId, new Date())) === 0) {
    await prisma.session.deleteMany({ where: { id: session.id } });
    return { refused: "sign-in-on-computer" };
  }
  return { token: session.token };
}

/** A channel's record, or null for one this code did not write. */
function recordOf(value: string): ChannelRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const { userId, sessionId, revoked } = (parsed ?? {}) as Partial<ChannelRecord>;
  if (typeof userId !== "string") return null;
  return {
    userId,
    ...(typeof sessionId === "string" ? { sessionId } : {}),
    ...(revoked === true ? { revoked } : {}),
  };
}

/** Ends the phone's session on `channel`. The channel keeps its record: it gets no second one. */
export async function revokeRelaySession(
  prisma: Pick<PrismaClient, "session" | "verification" | "$transaction">,
  channel: string,
) {
  const identifier = `${RECORD_PREFIX}${channel}`;
  const record = await prisma.verification.findFirst({ where: { identifier } });
  if (record) await revokeRecord(prisma, record);
}

/** Ends one record's session, or marks it revoked when its session is still being made. */
async function revokeRecord(
  prisma: Pick<PrismaClient, "session" | "$transaction">,
  record: { id: string; identifier: string },
) {
  const sessionId = await withRecord(prisma, record.identifier, async (tx) => {
    const current = await tx.verification.findFirst({
      where: { id: record.id },
      select: { value: true },
    });
    const parsed = current ? recordOf(current.value) : null;
    if (!parsed) return undefined;
    if (!parsed.sessionId) {
      await tx.verification.update({
        where: { id: record.id },
        data: { value: JSON.stringify({ ...parsed, revoked: true }) },
      });
    }
    return parsed.sessionId;
  });
  if (sessionId) await prisma.session.deleteMany({ where: { id: sessionId } });
}

/** Ends every phone session `userId` was given on this server, including one being made now. */
export async function revokeRelaySessionsOf(
  prisma: Pick<PrismaClient, "session" | "verification" | "$transaction">,
  userId: string,
) {
  const records = await prisma.verification.findMany({
    where: { identifier: { startsWith: RECORD_PREFIX } },
    select: { id: true, identifier: true, value: true },
  });
  for (const record of records) {
    if (recordOf(record.value)?.userId === userId) await revokeRecord(prisma, record);
  }
}

/** Records the time the user signed out on the computer, for a phone session made meanwhile. */
export async function markSignedOut(prisma: Pick<PrismaClient, "verification">, userId: string) {
  const identifier = `${SIGNED_OUT_PREFIX}${userId}`;
  const value = String(Date.now());
  const existing = await prisma.verification.findFirst({
    where: { identifier },
    select: { id: true },
  });
  if (existing) await prisma.verification.update({ where: { id: existing.id }, data: { value } });
  else {
    await prisma.verification.create({
      data: { id: randomUUID(), identifier, value, expiresAt: RECORD_EXPIRES },
    });
  }
}
