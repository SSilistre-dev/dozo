import type { DozoRevisable, DozoRevisionConfirmed } from "@rakazo/contracts";
import { rpcQuery } from "./query/query";

// What the server says about which messages Edit and Regenerate apply to, and what they remove.

export const revisableRead = (threadId: string) => rpcQuery("dozoMessages/revisable", { threadId });

/** What changing this message removes, as the server named it, sent back as what was confirmed. */
export function confirmedFor(
  revisable: DozoRevisable | undefined,
  messageId: string,
): DozoRevisionConfirmed | undefined {
  return revisable?.removedCounts
    ? {
        removes: revisable.removedCounts[messageId] ?? 0,
        lastMessageId: revisable.lastMessageId ?? null,
      }
    : undefined;
}

export function isNamed(revisable: DozoRevisable, kind: "edit" | "regenerate", messageId: string) {
  return kind === "edit"
    ? revisable.editMessageId === messageId ||
        (revisable.earlierEditMessageIds?.includes(messageId) ?? false)
    : revisable.regenerateMessageId === messageId ||
        (revisable.earlierRegenerateMessageIds?.includes(messageId) ?? false);
}

/** How many messages changing this one removes when it is an earlier one, else null. */
export function earlierRemoves(
  revisable: DozoRevisable | undefined,
  kind: "edit" | "regenerate",
  messageId: string,
): number | null {
  const ids =
    kind === "edit" ? revisable?.earlierEditMessageIds : revisable?.earlierRegenerateMessageIds;
  return ids?.includes(messageId) ? (revisable?.removedCounts?.[messageId] ?? 0) : null;
}
