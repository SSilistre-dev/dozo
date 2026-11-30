// What publishing a bot makes public: its definition, the fingerprint that pins it, its refusals.
import { createHash } from "node:crypto";
import type { Actor, DozoBotDefinition } from "@rakazo/contracts";
import {
  BotAvatarSetSchema,
  DozoBotDefinitionSchema,
  dozoBotShareHiddenField,
  dozoBotShareText,
  isBotAvatarValue,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { dozoAvatarForSave } from "./dozo-avatar-upload.js";

/** A field of the bot is over the limit a shared bot has. */
class BotShareTooLargeError extends ClientError {
  constructor(field: string) {
    super("BAD_REQUEST", `Over the limit for sharing: the bot's ${field}`, "BOT_SHARE_TOO_LARGE");
  }
}

/** A field holds characters a reader cannot see but a model reads. */
class BotShareHiddenTextError extends ClientError {
  constructor(field: string) {
    super(
      "BAD_REQUEST",
      `Remove hidden characters or joined emoji from the bot's ${field}`,
      "BOT_SHARE_HIDDEN_TEXT",
    );
  }
}

/** What would be published, or copied, is no longer what the person was shown. */
export class BotShareChangedError extends ClientError {
  constructor() {
    super("CONFLICT", "This bot changed. Look at it again first", "BOT_SHARE_CHANGED");
  }
}

/** The same text for the same definition, whatever order a stored copy keeps its keys in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function botShareFingerprint(definition: DozoBotDefinition): string {
  return createHash("sha256").update(canonical(definition)).digest("hex");
}

/**
 * The definition publishing would make public: the bot's name, avatar (an uploaded picture only
 * when included), instructions, description, and its own scheduled routines as name, prompt and
 * schedule. Refused as not found unless the caller owns the bot.
 */
export async function botShareDefinition(
  prisma: Pick<PrismaClient, "bot" | "routine">,
  actor: Actor,
  botId: string,
  includePicture: boolean,
): Promise<{ definition: DozoBotDefinition; hasPicture: boolean }> {
  const bot = await prisma.bot.findFirst({
    where: { id: botId, spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
    select: { name: true, description: true, instructions: true, color: true, avatarSet: true },
  });
  if (!bot) throw new IsolationError();
  // Another member's routine on this bot holds their words, not the owner's.
  const routines = await prisma.routine.findMany({
    where: { botId, spaceId: actor.spaceId, userId: actor.userId },
    select: { name: true, prompt: true, crons: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const hasPicture = bot.color.startsWith("data:image/");
  const keep = isBotAvatarValue(bot.color) && (!hasPicture || includePicture);
  // A picture is encoded again, as an upload is, so nothing but its pixels goes public.
  const color = !keep ? null : hasPicture ? await dozoAvatarForSave(bot.color) : bot.color;
  const shown = {
    name: dozoBotShareText(bot.name),
    avatar: { color, avatarSet: BotAvatarSetSchema.catch("organic").parse(bot.avatarSet) },
    // Trimmed as a copy stores instructions, so the copy holds exactly what was shown.
    instructions: dozoBotShareText(bot.instructions).replace(/^\n+/, "").trimEnd(),
    description: dozoBotShareText(bot.description),
    routines: routines
      .filter((routine) => routine.crons.length > 0)
      .map(({ name, prompt, crons }) => ({
        name: dozoBotShareText(name),
        prompt: dozoBotShareText(prompt),
        crons: crons.map(dozoBotShareText),
      })),
  };
  const hidden = dozoBotShareHiddenField(shown);
  if (hidden) throw new BotShareHiddenTextError(hidden);
  const parsed = DozoBotDefinitionSchema.safeParse(shown);
  if (!parsed.success) throw new BotShareTooLargeError(String(parsed.error.issues[0]?.path[0]));
  return { definition: parsed.data, hasPicture };
}
