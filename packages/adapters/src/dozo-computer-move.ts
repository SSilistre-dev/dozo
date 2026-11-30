import path from "node:path";
import type { AdapterContext, AgentHomeStore, PortableFile } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { computerScopeKey, teamComputerUserId } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { isTeamBotFolderName, teamBrowserProfileName } from "./computers/computer-workspace.js";
import { sandboxKindCapabilities } from "./computers/sandbox/sandbox-kind-capabilities.js";
import { largeFiles } from "./dozo-computer-move-files.js";
import { holdId, openHome, releaseHolds } from "./dozo-computer-move-home.js";
import type { ComputerMoveDeps, Entry, MovingComputer } from "./dozo-computer-move-types.js";
import {
  BOT_FILES_NOT_MOVED,
  BOT_FILES_TOO_LARGE,
  BOT_FILES_UNMOVABLE,
  BotFilesNotMovedError,
  MAX_MOVED_FILE_BYTES,
} from "./dozo-computer-move-types.js";
import { shouldSkipPortableWorkspaceFile } from "./storage/workspace-save-policy.js";

export { absentPath } from "./dozo-computer-move-files.js";
export type { ComputerMoveDeps, MovingComputer } from "./dozo-computer-move-types.js";
export {
  BOT_FILES_NOT_MOVED,
  BOT_FILES_TOO_LARGE,
  BOT_FILES_UNMOVABLE,
  BotFilesNotMovedError,
  MAX_MOVED_FILE_BYTES,
} from "./dozo-computer-move-types.js";

/** The lease a switch holds; one left lapsed in the table is a switch to finish. */
export const switchLeaseKey = (botId: string) => `dozo-computer-switch:${botId}`;
/** A lapsed row the sweep finishes: the Team Computer still holds a bot that left it. */
export const switchDueKey = (botId: string) => `dozo-computer-switch-due:${botId}`;

/** How many names a refusal for large files shows; the rest are counted. */
const LARGE_NAMES_SHOWN = 3;

export function movesBotFiles(kind: string) {
  return sandboxKindCapabilities(kind).movesBotFiles === true;
}

/**
 * Switch a bot to another computer and move its files and browser profile there: on a Team
 * Computer they are `bots/<id>` and `.browser-profiles/<profile>`, on its Own computer the home's
 * visible entries and the same profile. `shared/` and the Own computer's hidden entries stay.
 *
 * Copy and check, then `flip` (the bot's computer changes, fenced by the caller's lease, and the
 * caller records that the computer it left is due a cleanup), then, while `stillHeld` confirms
 * the lease, delete what it left and call `cleared`. A copy or flip that fails removes the copy
 * and leaves the bot where it was. A cleanup that fails or never ran is the sweep's
 * (`recoverBotComputerSwitch`). The caller holds `switchLeaseKey` and the bot does not run.
 */
export async function moveBotComputerFiles<T>(
  deps: ComputerMoveDeps,
  input: {
    botId: string;
    from: MovingComputer;
    to: MovingComputer;
    flip: () => Promise<T>;
    stillHeld?: () => Promise<void>;
    cleared?: () => Promise<void>;
  },
  context: AdapterContext,
): Promise<T> {
  const { botId, from, to, flip } = input;
  // Nothing to move: the same computer, or one that never started and so holds nothing.
  const unmovable = !movesBotFiles(from.kind) || !movesBotFiles(to.kind);
  if (from.id === to.id || (unmovable && !from.providerRef)) {
    const flipped = await flip();
    await input.cleared?.();
    return flipped;
  }
  if (unmovable) throw new BotFilesNotMovedError(BOT_FILES_UNMOVABLE);
  const profile = teamBrowserProfileName(botId);
  if (!isTeamBotFolderName(botId) || !profile) throw new BotFilesNotMovedError();
  const ctx: AdapterContext = { ...context, botId, screenLeaseId: undefined };
  const held: MovingComputer[] = [];
  try {
    const source = await openHome(deps, from, botId, ctx, held);
    const dest = await openHome(deps, to, botId, ctx, held);
    const written: Array<{ path: string; size: number }> = [];
    let flipped: T;
    try {
      await source.releaseScreen();
      const large = await largeFiles(source.root, botId, from.scope, profile, ctx.signal);
      if (large.length) throw new BotFilesNotMovedError(tooLarge(large));
      for await (const file of botFiles(deps.home, input, profile, ctx)) {
        if (file.content.byteLength > MAX_MOVED_FILE_BYTES) {
          throw new BotFilesNotMovedError(tooLarge([file.path]));
        }
        ctx.signal.throwIfAborted();
        await dest.write(file);
        written.push({ path: file.path, size: file.content.byteLength });
      }
      await dest.verify(written);
      // A switch that lost its lease must not change the bot's computer behind the next one.
      ctx.signal.throwIfAborted();
      flipped = await flip();
    } catch (error) {
      // The bot stays where it was, so no part of the copy may stay: on a Team Computer the
      // other bots could read it, on its Own computer it would hide files the bot no longer has.
      await bestEffort(
        "bot file move rollback",
        dest.removeFiles(written.map((file) => file.path)),
      );
      throw notMoved(error);
    }
    const moved: Entry[] =
      from.scope === "team"
        ? [["bots", botId]]
        : (await ownRootEntries(deps.home, from.homeKey, ctx)).map((name) => ["", name] as const);
    moved.push([".browser-profiles", profile]);
    try {
      // A switch whose lease lapsed leaves the cleanup to whoever holds it now.
      await input.stillHeld?.();
      await source.removeEntries(moved);
      await input.cleared?.();
    } catch (error) {
      getLogger().error("bot file move cleanup", error);
    }
    return flipped;
  } catch (error) {
    throw notMoved(error);
  } finally {
    await releaseHolds(deps.prisma, botId, held);
  }
}

function notMoved(error: unknown) {
  if (error instanceof ClientError) return error;
  getLogger().error("bot file move", error);
  return new BotFilesNotMovedError(BOT_FILES_NOT_MOVED, { cause: error });
}

/** The first few names, then how many more: the refusal stays one short line. */
function tooLarge(names: readonly string[]) {
  const shown = names.slice(0, LARGE_NAMES_SHOWN).join(", ");
  const more = names.length - LARGE_NAMES_SHOWN;
  return `${BOT_FILES_TOO_LARGE}: ${shown}${more > 0 ? ` (+${more})` : ""}`;
}

/**
 * Finish a switch that stopped part way (its process died, or the computer it left could not be
 * cleared): free the computers it held, and when the bot is on its Own computer, remove its
 * folder and profile from the Team Computer. On the Team Computer, its Own computer is cleared
 * only when `cleanupDue` (the switch changed the bot's computer, so everything there was copied
 * first); a copy from a switch that never got that far stays private there. Clears the bot's
 * switching flag once the switch is clearly not running. Returns whether nothing is left to do.
 * The caller holds `switchLeaseKey`.
 */
export async function recoverBotComputerSwitch(
  deps: ComputerMoveDeps,
  botId: string,
  context: AdapterContext,
  staleMs: number,
  cleanupDue = false,
): Promise<boolean> {
  await deps.prisma.computer.updateMany({
    where: { maintenanceId: holdId(botId) },
    data: { maintenanceId: null },
  });
  const bot = await deps.prisma.bot.findUnique({
    where: { id: botId },
    select: {
      spaceId: true,
      userId: true,
      computerSwitching: true,
      updatedAt: true,
      computer: { select: { scope: true } },
    },
  });
  if (!bot) return true;
  const profile = teamBrowserProfileName(botId);
  const onOwn = bot.computer?.scope === "dedicated";
  if (profile && isTeamBotFolderName(botId) && (onOwn || cleanupDue)) {
    // The computer the bot left: the Space's Team Computer, or its own.
    const left = await deps.prisma.computer.findUnique({
      where: {
        scopeKey: onOwn
          ? computerScopeKey({
              mode: "team",
              spaceId: bot.spaceId,
              userId: await teamComputerUserId(deps.prisma, bot),
            })
          : computerScopeKey({
              mode: "dedicated",
              spaceId: bot.spaceId,
              userId: bot.userId,
              botId,
            }),
      },
      select: { id: true, homeKey: true, kind: true, providerRef: true, scope: true },
    });
    if (left && movesBotFiles(left.kind)) {
      const ctx: AdapterContext = { ...context, botId, screenLeaseId: undefined };
      const held: MovingComputer[] = [];
      try {
        const home = await openHome(deps, left, botId, ctx, held);
        const entries: Entry[] = onOwn
          ? [["bots", botId]]
          : (await ownRootEntries(deps.home, left.homeKey, ctx)).map((name) => ["", name] as const);
        entries.push([".browser-profiles", profile]);
        await home.removeEntries(entries);
      } catch (error) {
        getLogger().warn("bot file move recovery", { error });
        return false;
      } finally {
        await releaseHolds(deps.prisma, botId, held);
      }
    }
  }
  if (!bot.computerSwitching) return true;
  // A switch sets the flag a moment before it takes its lease: only an old flag is a dead one.
  if (Date.now() - bot.updatedAt.getTime() < staleMs) return false;
  await deps.prisma.bot.updateMany({
    where: { id: botId, computerSwitching: true, updatedAt: bot.updatedAt },
    data: { computerSwitching: false },
  });
  return true;
}

/** The bot's files on the computer it leaves, with their paths on the one it joins. */
async function* botFiles(
  home: AgentHomeStore,
  { botId, from, to }: { botId: string; from: MovingComputer; to: MovingComputer },
  profile: string,
  context: AdapterContext,
): AsyncGenerator<PortableFile> {
  const filesDirectory = (computer: MovingComputer) =>
    computer.scope === "team" ? `bots/${botId}` : "";
  for await (const file of home.exportHome(from.homeKey, context, {
    directory: filesDirectory(from),
    skipHidden: from.scope !== "team",
  })) {
    yield { ...file, path: path.posix.join(filesDirectory(to), file.path) };
  }
  const profileDirectory = `.browser-profiles/${profile}`;
  for await (const file of home.exportHome(from.homeKey, context, {
    directory: profileDirectory,
  })) {
    const relative = `${profileDirectory}/${file.path}`;
    if (shouldSkipPortableWorkspaceFile(relative)) continue;
    yield { ...file, path: relative };
  }
}

async function ownRootEntries(home: AgentHomeStore, homeKey: string, context: AdapterContext) {
  return (await home.list(homeKey, "", context))
    .map((entry) => path.posix.basename(entry.path))
    .filter((name) => !name.startsWith("."));
}
