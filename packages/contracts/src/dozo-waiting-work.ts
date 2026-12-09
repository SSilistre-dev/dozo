import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";

const DozoWaitingWorkSchema = /* @__PURE__ */ (() =>
  z.object({
    approvals: z.object({
      /** Every approval card this person may answer, across the Spaces their inbox shows. */
      count: z.number().int().min(0),
      /** The newest cards first, at most 20. */
      items: z
        .array(
          z.object({
            spaceId: Id,
            botId: Id,
            groupId: Id.nullable(),
            threadId: Id,
            /** The bot's extra chat the card is in; null in its main chat or a group. */
            chatId: Id.nullable(),
            runId: Id,
            botName: z.string(),
            title: z.string(),
            createdAt: z.string(),
          }),
        )
        .max(20),
    }),
    /** The same count as the push badge. */
    unreadChats: z.number().int().min(0),
  }))();
export type DozoWaitingWork = z.infer<typeof DozoWaitingWorkSchema>;

/** What waits for the signed-in person: approval cards to answer, and unread chats. */
export const dozoWaitingWorkContract = /* @__PURE__ */ (() => ({
  summary: oc.output(DozoWaitingWorkSchema),
}))();
