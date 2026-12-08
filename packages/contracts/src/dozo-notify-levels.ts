import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";
import type { ChatAlert } from "./threads/thread.js";
import { chatAlertNeedsAttention } from "./threads/thread.js";

/**
 * How much one device notifies: everything, only when the person is needed (a question, an
 * approval, a takeover or a failure), or nothing. A bot has the same three: its upstream
 * `notifyOnFinish` switch is on or off, and `neededOnly` narrows it while on.
 */
export const DOZO_NOTIFY_LEVELS = ["all", "needed", "off"] as const;
export type DozoNotifyLevel = (typeof DOZO_NOTIFY_LEVELS)[number];
const Level = /* @__PURE__ */ (() => z.enum(DOZO_NOTIFY_LEVELS))();

/** Whether a notice of this kind gets through a level. */
export function dozoNotifyAllows(level: DozoNotifyLevel, kind: ChatAlert["kind"]): boolean {
  return level === "all" || (level === "needed" && chatAlertNeedsAttention(kind));
}

const BotNeeded = /* @__PURE__ */ (() => z.object({ neededOnly: z.boolean() }))();
/** A phone is named by its Expo push token, which it reads itself; the server keeps a digest. */
const Token = /* @__PURE__ */ (() => z.string().min(1).max(512))();

export const dozoNotifyLevelsContract = /* @__PURE__ */ (() => ({
  bot: {
    get: oc.input(z.object({ botId: Id })).output(BotNeeded),
    /** For every member of the bot's Space, as its upstream switch is. */
    set: oc.input(z.object({ botId: Id, neededOnly: z.boolean() })).output(BotNeeded),
  },
  device: {
    get: oc.input(z.object({ token: Token })).output(z.object({ level: Level })),
    set: oc.input(z.object({ token: Token, level: Level })).output(z.object({ level: Level })),
  },
}))();
