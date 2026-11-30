// The refusal, limits and shapes a bot-file move shares between its steps.
import type { AgentHomeStore, SandboxProvider } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";

export const BOT_FILES_NOT_MOVED = "Couldn't move this bot's files. Try again.";
export const BOT_FILES_UNMOVABLE = "This computer can't move a bot's files.";
/** Followed by ": " and the files' names. */
export const BOT_FILES_TOO_LARGE = "Files over 12 MB can't move";
/**
 * The largest file a move carries: what a running computer accepts in one write (16 MB of
 * base64), held to on every computer so a switch never depends on whether one is running.
 */
export const MAX_MOVED_FILE_BYTES = 12 * 1024 * 1024;

/** The switch is undone: the bot stays on its computer with its files. */
export class BotFilesNotMovedError extends ClientError {
  constructor(message = BOT_FILES_NOT_MOVED, options?: ErrorOptions) {
    super("CONFLICT", message, "BOT_FILES_NOT_MOVED", options);
  }
}

export interface MovingComputer {
  id: string;
  homeKey: string;
  kind: string;
  providerRef: string | null;
  scope: string;
}

export interface ComputerMoveDeps {
  prisma: PrismaClient;
  sandbox: SandboxProvider;
  home: AgentHomeStore;
  dataDir?: string;
}

export type Entry = readonly [parent: "" | "bots" | ".browser-profiles", name: string];
