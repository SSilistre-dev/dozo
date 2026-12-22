import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";

/** A bot's chat: its main chat, or one of its extra chats (`chatId`). */
const ChatInput = /* @__PURE__ */ (() => z.object({ botId: Id, chatId: Id.optional() }))();

const DozoChatContextSchema = /* @__PURE__ */ (() =>
  z.object({
    /**
     * How full the model's context was on the chat's latest answer, as a whole percent of the
     * model's context window. Null when the server cannot tell: no answer measured yet, a model
     * whose window it does not know, or the chat compacted since.
     */
    percent: z.number().int().min(0).max(100).nullable(),
    /** Whether the caller may compact, and the chat has messages its summary does not cover yet. */
    compactable: z.boolean(),
  }))();
export type DozoChatContext = z.infer<typeof DozoChatContextSchema>;

/** How full a chat's context is, and summarizing the chat so far into it on request. */
export const dozoChatContextContract = /* @__PURE__ */ (() => ({
  get: oc.input(ChatInput).output(DozoChatContextSchema),
  /** Summarizes every message so far; refused when there is nothing to summarize. */
  compact: oc.input(ChatInput).output(z.object({ ok: z.literal(true) })),
}))();
