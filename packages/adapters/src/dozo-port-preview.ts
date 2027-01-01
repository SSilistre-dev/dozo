import { randomUUID } from "node:crypto";
import type { PortPreviewGrant, PortPreviewTarget } from "@rakazo/core/node/dozo-port-preview";
import {
  isPreviewablePort,
  newPortPreviewLabel,
  PORT_PREVIEW_MAX_PORTS_PER_BOT,
  PORT_PREVIEW_SESSION_TTL_MS,
  portPreviewHolder,
  portPreviewOrigin,
} from "@rakazo/core/node/dozo-port-preview";
import type { PrismaClient } from "@rakazo/db";
import { advisoryLock, dozoPortPreviewLock } from "@rakazo/db";
import { sandboxKindCapabilities } from "./computers/sandbox/sandbox-kind-capabilities.js";
import type { PortTargetComputer, PortTargetState } from "./dozo-port-target.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw" | "$transaction">;
export type ReadPortTarget = (
  computer: PortTargetComputer,
  port: number,
) => Promise<PortTargetState>;

/** The computer kind's own read of a port, or undefined where its provider declares none. */
export function portTargetReader(kind: string | null | undefined): ReadPortTarget | undefined {
  return sandboxKindCapabilities(kind).portTarget;
}

/** Whether port previews are on for this server and the computer's provider can serve them. */
export function portPreviewOffered(kind: string | null | undefined, env = process.env): boolean {
  return portPreviewOrigin(env) !== null && portTargetReader(kind) !== undefined;
}

const NOT_RUNNING = "Your computer is not running. Start the server, then call preview_port again.";

function refusal(state: Exclude<PortTargetState["state"], "open">, port: number): string {
  switch (state) {
    case "loopback":
      return `The server on port ${port} listens on 127.0.0.1 only. Restart it on 0.0.0.0, then call preview_port again.`;
    case "closed":
      return `Nothing listens on port ${port}. Start the server in the background first.`;
    case "reserved":
      return `Port ${port} belongs to the computer itself. Use another port.`;
    default:
      return NOT_RUNNING;
  }
}

/**
 * preview_port: the bot says a server on its computer is ready to open. Only a port something
 * listens on from outside the computer is kept, for this boot of the computer. The person opens it
 * from the computer panel, which re-reads its ports on the chat's own change signal.
 */
export async function previewPort(ctx: RunContext, call: ToolCall) {
  const port = call.args.port;
  if (!isPreviewablePort(port)) return call.finish({ error: "Use a port from 1024 to 65535." });
  const computer = await ctx.deps.prisma.computer.findUnique({
    where: { id: ctx.computer.stored.id },
    select: { id: true, kind: true, state: true, providerRef: true, homeKey: true, spaceId: true },
  });
  const read = portTargetReader(computer?.kind);
  if (!computer?.providerRef || computer.state !== "running" || !read || !portPreviewOrigin())
    return call.finish({ error: NOT_RUNNING });
  const target = await read(
    { providerRef: computer.providerRef, homeKey: computer.homeKey, spaceId: computer.spaceId },
    port,
  );
  if (target.state !== "open") return call.finish({ error: refusal(target.state, port) });
  const opened = await openPortPreview(ctx.deps.prisma, {
    spaceId: ctx.run.spaceId,
    botId: ctx.bot.id,
    computerId: computer.id,
    port,
  });
  if (opened === "limit")
    return call.finish({
      error: `You already have ${PORT_PREVIEW_MAX_PORTS_PER_BOT} ports open for preview on this computer. Reuse one of them.`,
    });
  if (opened === "not_running") return call.finish({ error: NOT_RUNNING });
  return call.finish({ port, opened: true });
}

/**
 * Keep a port open for preview on the computer's current boot: the same label when it already is,
 * a new one otherwise. Rows of an earlier boot or another computer close first. Serialized per bot,
 * so concurrent calls never pass the per-bot limit.
 */
export async function openPortPreview(
  prisma: Db,
  input: { spaceId: string; botId: string; computerId: string; port: number },
): Promise<{ label: string } | "limit" | "not_running"> {
  const { spaceId, botId, computerId, port } = input;
  return prisma.$transaction(async (tx) => {
    await advisoryLock(tx, dozoPortPreviewLock(botId));
    await tx.$executeRaw`
      UPDATE dozo_port_previews p SET "closedAt" = CURRENT_TIMESTAMP
      WHERE p."botId" = ${botId} AND p."closedAt" IS NULL AND NOT EXISTS (
        SELECT 1 FROM computers c
        WHERE c.id = ${computerId} AND c.id = p."computerId" AND c.state = 'running'
          AND c."runningSince" = p."runningSince"
      )`;
    // Closed previews of the bot are kept a week for nothing but their label's uniqueness.
    await tx.$executeRaw`
      DELETE FROM dozo_port_previews
      WHERE "botId" = ${botId} AND "closedAt" < CURRENT_TIMESTAMP - interval '7 days'`;
    const open = await tx.$queryRaw<Array<{ label: string; port: number }>>`
      SELECT label, port FROM dozo_port_previews WHERE "botId" = ${botId} AND "closedAt" IS NULL`;
    const same = open.find((row) => row.port === port);
    if (same) return { label: same.label };
    if (open.length >= PORT_PREVIEW_MAX_PORTS_PER_BOT) return "limit";
    const [row] = await tx.$queryRaw<Array<{ label: string }>>`
      INSERT INTO dozo_port_previews ("id", "spaceId", "botId", "computerId", "port", "label", "runningSince")
      SELECT ${randomUUID()}, ${spaceId}, ${botId}, c.id, ${port}, ${newPortPreviewLabel()}, c."runningSince"
      FROM computers c
      JOIN bots b ON b.id = ${botId} AND b."computerId" = c.id AND b."archivedAt" IS NULL
      WHERE c.id = ${computerId} AND c."spaceId" = ${spaceId} AND c.state = 'running'
        AND c."runningSince" IS NOT NULL
      RETURNING label`;
    return row ?? "not_running";
  });
}

/** The bot's ports open for preview on its computer's current boot, from the database only. */
export async function listPortPreviews(
  prisma: Pick<PrismaClient, "$queryRaw">,
  input: { spaceId: string; botId: string },
): Promise<number[]> {
  const rows = await prisma.$queryRaw<Array<{ port: number }>>`
    SELECT p.port FROM dozo_port_previews p
    JOIN bots b ON b.id = p."botId" AND b."computerId" = p."computerId" AND b."archivedAt" IS NULL
    JOIN computers c ON c.id = p."computerId"
    WHERE p."botId" = ${input.botId} AND p."spaceId" = ${input.spaceId} AND p."closedAt" IS NULL
      AND c.state = 'running' AND c."runningSince" = p."runningSince"
    ORDER BY p.port`;
  return rows.map((row) => row.port);
}

/** The label of one open port on the current boot, or null. */
export async function openPortPreviewLabel(
  prisma: Pick<PrismaClient, "$queryRaw">,
  input: { spaceId: string; botId: string; computerId: string; port: number },
): Promise<string | null> {
  const [row] = await prisma.$queryRaw<Array<{ label: string }>>`
    SELECT p.label FROM dozo_port_previews p
    JOIN computers c ON c.id = p."computerId"
    WHERE p."botId" = ${input.botId} AND p."spaceId" = ${input.spaceId}
      AND p."computerId" = ${input.computerId} AND p.port = ${input.port} AND p."closedAt" IS NULL
      AND c.state = 'running' AND c."runningSince" = p."runningSince"`;
  return row?.label ?? null;
}

/** What a grant for one preview names, read when the app is asked for one; null when there is none to give. */
export async function portPreviewForGrant(
  prisma: Pick<PrismaClient, "$queryRaw">,
  label: string,
): Promise<{
  spaceId: string;
  botId: string;
  computerId: string;
  port: number;
  botGeneration: number;
  computerGeneration: number;
} | null> {
  const [row] = await prisma.$queryRaw<
    Array<{
      spaceId: string;
      botId: string;
      computerId: string;
      port: number;
      botGeneration: number;
      computerGeneration: number;
    }>
  >`
    SELECT p."spaceId", p."botId", p."computerId", p.port,
      b."screenGeneration" AS "botGeneration", c."screenGeneration" AS "computerGeneration"
    FROM dozo_port_previews p
    JOIN bots b ON b.id = p."botId" AND b."computerId" = p."computerId" AND b."archivedAt" IS NULL
    JOIN computers c ON c.id = p."computerId"
    WHERE p.label = ${label} AND p."closedAt" IS NULL AND b."spaceId" = p."spaceId"
      AND c.state = 'running' AND c."runningSince" = p."runningSince"`;
  return row ?? null;
}

export type PortPreviewEntry = "created" | "used" | "refused" | "asleep";

/**
 * Turn a grant into a session once. Everything the grant names is checked again first: the
 * preview is still open on this boot, the bot is live on that computer at the same generations,
 * and the person is still a member of its Space. A sleeping computer is refused without using the
 * grant. Runs as the system: the caller has authenticated the web server and opened the grant.
 */
export async function enterPortPreview(
  prisma: Pick<PrismaClient, "$queryRaw">,
  grant: PortPreviewGrant,
  tokenHash: string,
): Promise<PortPreviewEntry> {
  const [row] = await prisma.$queryRaw<Array<{ id: string; state: string; current: boolean }>>`
    SELECT p.id, c.state,
      (c."runningSince" IS NOT DISTINCT FROM p."runningSince"
        AND b."screenGeneration" = ${grant.botGeneration}
        AND c."screenGeneration" = ${grant.computerGeneration}) AS "current"
    FROM dozo_port_previews p
    JOIN bots b ON b.id = p."botId"
    JOIN computers c ON c.id = p."computerId"
    JOIN space_members m ON m."spaceId" = b."spaceId" AND m."userId" = ${grant.userId}
    WHERE p.label = ${grant.label} AND p."botId" = ${grant.botId} AND p.port = ${grant.port}
      AND p."computerId" = ${grant.computerId} AND p."spaceId" = ${grant.spaceId}
      AND b."spaceId" = ${grant.spaceId} AND p."closedAt" IS NULL
      AND b."archivedAt" IS NULL AND b."computerId" = p."computerId"`;
  if (!row) return "refused";
  if (row.state !== "running") return "asleep";
  if (!row.current) return "refused";
  // Sessions past their hour are spent; their grants expired long before, so the nonces go too.
  await prisma.$queryRaw`
    DELETE FROM dozo_port_preview_sessions
    WHERE "previewId" = ${row.id} AND "expiresAt" < CURRENT_TIMESTAMP
    RETURNING "tokenHash"`;
  const created = await prisma.$queryRaw<Array<{ tokenHash: string }>>`
    INSERT INTO dozo_port_preview_sessions
      ("tokenHash", "grantNonce", "previewId", "userId", "spaceId", "botGeneration", "computerGeneration", "expiresAt")
    VALUES (${tokenHash}, ${grant.nonce}, ${row.id}, ${grant.userId}, ${grant.spaceId},
      ${grant.botGeneration}, ${grant.computerGeneration},
      CURRENT_TIMESTAMP + make_interval(secs => ${PORT_PREVIEW_SESSION_TTL_MS / 1000}::int))
    ON CONFLICT DO NOTHING
    RETURNING "tokenHash"`;
  return created.length > 0 ? "created" : "used";
}

export type PortPreviewResolution =
  | { state: "open"; target: PortPreviewTarget }
  | { state: "refused" | "asleep" | "unreachable" };

/**
 * Where one request of a preview session goes, decided again from the database and the computer:
 * the session is live and names this label, the preview is open on this boot, the bot is live on
 * that computer at the session's generations, and the person is still a member. A computer that
 * is not running is asleep; nothing here starts, resumes or extends it.
 */
export async function resolvePortPreview(
  prisma: Pick<PrismaClient, "$queryRaw">,
  label: string,
  tokenHash: string,
  readTarget: (kind: string) => ReadPortTarget | undefined = portTargetReader,
): Promise<PortPreviewResolution> {
  const [row] = await prisma.$queryRaw<
    Array<{
      port: number;
      kind: string;
      state: string;
      providerRef: string | null;
      homeKey: string;
      spaceId: string;
      userId: string;
      current: boolean;
    }>
  >`
    SELECT p.port, c.kind, c.state, c."providerRef", c."homeKey", c."spaceId", s."userId",
      (c."runningSince" IS NOT DISTINCT FROM p."runningSince"
        AND b."screenGeneration" = s."botGeneration"
        AND c."screenGeneration" = s."computerGeneration") AS "current"
    FROM dozo_port_preview_sessions s
    JOIN dozo_port_previews p ON p.id = s."previewId"
    JOIN bots b ON b.id = p."botId"
    JOIN computers c ON c.id = p."computerId"
    JOIN space_members m ON m."spaceId" = b."spaceId" AND m."userId" = s."userId"
    WHERE s."tokenHash" = ${tokenHash} AND p.label = ${label}
      AND s."expiresAt" > CURRENT_TIMESTAMP AND s."spaceId" = b."spaceId"
      AND p."closedAt" IS NULL AND b."archivedAt" IS NULL AND b."computerId" = p."computerId"`;
  if (!row) return { state: "refused" };
  if (row.state !== "running" || !row.providerRef) return { state: "asleep" };
  if (!row.current) return { state: "refused" };
  const read = readTarget(row.kind);
  if (!read) return { state: "refused" };
  const target = await read(
    { providerRef: row.providerRef, homeKey: row.homeKey, spaceId: row.spaceId },
    row.port,
  );
  if (target.state === "open")
    return {
      state: "open",
      target: {
        hostname: target.hostname,
        port: row.port,
        container: row.providerRef,
        holder: portPreviewHolder(row.userId),
      },
    };
  return {
    state: target.state === "stopped" || target.state === "unavailable" ? "asleep" : "unreachable",
  };
}
