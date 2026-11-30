import { ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DozoRevisionConfirmed, MessageAuthor } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { Alert } from "react-native";
import type { MobileMessage } from "./api/mobile-types";
import { errorText } from "./api/user-error";
import { blockPerson } from "./dozo-blocked-people";
import type { DozoMessageAction } from "./dozo-message-actions-menu";
import { pinsRead } from "./dozo-message-actions-pins";
import {
  confirmedFor,
  earlierRemoves,
  isNamed,
  revisableRead,
} from "./dozo-message-actions-revision";
import { queryClient, rpcQuery, useSave } from "./query/query";

export type { DozoMessageAction } from "./dozo-message-actions-menu";
export { dozoMenuEntries, dozoSheetGroups } from "./dozo-message-actions-menu";
export { pinLabel, useDozoChatPins, useDozoPins } from "./dozo-message-actions-pins";
export { revisableRead } from "./dozo-message-actions-revision";

/**
 * Edit, Regenerate, Pin, Share replay, Report and Block in a message's menu. The server names the
 * messages Edit and Regenerate apply to; the iOS menu is built before it opens, so the chat keeps
 * that answer current (`useDozoThreadMenus`) and each message only reads it. An earlier message
 * removes every later one, so it is confirmed first.
 */

/**
 * Going back to an earlier message removes the later ones: the person says so first, told how
 * many go.
 */
export function confirmRemoval(
  t: ReturnType<typeof useLingui>["t"],
  count: number,
  act: () => void,
): void {
  Alert.alert(
    t`${plural(count, { one: "Remove # message?", other: "Remove # messages?" })}`,
    undefined,
    [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Remove`, style: "destructive", onPress: act },
    ],
  );
}

/**
 * After a refusal the chat may have changed since the confirm (a turn arrived and finished): read
 * again and, when the message can still change this way, ask again with what would go now. Whether
 * it asked.
 */
export async function askAgain(
  t: ReturnType<typeof useLingui>["t"],
  change: { threadId: string; messageId: string; kind: "edit" | "regenerate" },
  error: Error,
  act: (confirmed: DozoRevisionConfirmed | undefined) => void,
): Promise<boolean> {
  if ((error as { code?: unknown }).code !== "MESSAGE_NOT_REVISABLE") return false;
  const { threadId, messageId, kind } = change;
  const fresh = await queryClient.fetchQuery({ ...revisableRead(threadId), staleTime: 0 });
  if (!isNamed(fresh, kind, messageId)) return false;
  const confirmed = confirmedFor(fresh, messageId);
  confirmRemoval(t, confirmed?.removes ?? 0, () => act(confirmed));
  return true;
}

// The edit screen takes the text from here rather than from its route, which would carry it.
const editDrafts = new Map<string, EditDraft>();

/**
 * The text Edit opens with, how many later messages sending it removes (null: none, so it does
 * not ask), and what to send back as confirmed.
 */
export type EditDraft = {
  text: string;
  removes: number | null;
  confirmed?: DozoRevisionConfirmed;
};

/**
 * How Edit opens its screen, set by the chat's module (`dozo-thread-menus.ts`) so a message row
 * never loads the router itself.
 */
let openEdit: ((threadId: string, messageId: string) => void) | null = null;

export function setDozoEditOpener(open: (threadId: string, messageId: string) => void): void {
  openEdit = open;
}

/** How Report opens the feedback form, set the same way as Edit's opener. */
let openReport: ((threadId: string, messageId: string) => void) | null = null;

export function setDozoReportOpener(open: (threadId: string, messageId: string) => void): void {
  openReport = open;
}

/** How Share replay opens its review, set the same way as Edit's opener. */
let openReplay: ((messageId: string) => void) | null = null;

export function setDozoReplayOpener(open: (messageId: string) => void): void {
  openReplay = open;
}

/** What the edit screen opens with, once. */
export function takeEditDraft(messageId: string): EditDraft {
  const draft = editDrafts.get(messageId) ?? { text: "", removes: null };
  editDrafts.delete(messageId);
  return draft;
}

function messageText(message: MobileMessage): string {
  return message.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n");
}

/**
 * What this message's menu adds: Edit, Regenerate, then Pin or Unpin, as the server allows, and
 * Report on a message someone else wrote (a bot's reply, another member's message) while the
 * server takes feedback, and Block on another member's message.
 */
export function useDozoMessageActions(
  message: MobileMessage,
  readOnly: boolean,
  inGroup: boolean,
  /** Another person wrote it, in a shared chat. */
  otherAuthor?: MessageAuthor,
): DozoMessageAction[] {
  const { t } = useLingui();
  const threadId = message.threadId ?? "";
  const messageId = message.id;
  const reportable = message.role !== "user" || Boolean(otherAuthor);
  const sent = Boolean(threadId) && !messageId.startsWith("progress:");
  const revisable = useQuery(
    {
      ...revisableRead(threadId),
      enabled: sent && !readOnly && !inGroup,
      staleTime: Infinity,
    },
    queryClient,
  ).data;
  const pins = useQuery({ ...pinsRead(threadId), enabled: sent, staleTime: Infinity }, queryClient)
    .data?.pins;
  const feedback = useQuery(
    { ...rpcQuery("dozoFeedback/status"), enabled: sent && reportable, staleTime: Infinity },
    queryClient,
  ).data;
  const failed = (error: Error) => Alert.alert(errorText(error, t`Try again.`));
  const regenerate = useSave({
    save: (confirmed: DozoRevisionConfirmed | undefined, send) =>
      send("dozoMessages/regenerate", { threadId, messageId, confirmed }),
    stale: [revisableRead(threadId).queryKey],
    onFailed: (error) =>
      void askAgain(t, { threadId, messageId, kind: "regenerate" }, error, (confirmed) =>
        saves.current.regenerate.run(confirmed),
      ).then((asked) => {
        if (!asked) failed(error);
      }),
  });
  const pin = useSave({
    save: (pinned: boolean, send) => send("dozoMessages/pin", { threadId, messageId, pinned }),
    stale: [pinsRead(threadId).queryKey],
    onFailed: failed,
  });
  const editRemoves = sent ? earlierRemoves(revisable, "edit", messageId) : null;
  const regenerateRemoves = sent ? earlierRemoves(revisable, "regenerate", messageId) : null;
  const canEdit = editRemoves !== null || (sent && revisable?.editMessageId === messageId);
  const canRegenerate =
    regenerateRemoves !== null || (sent && revisable?.regenerateMessageId === messageId);
  const pinned = pins?.some((entry) => entry.messageId === messageId) ?? false;
  const showPin = sent && pins !== undefined;
  const showReport = sent && reportable && Boolean(feedback?.mode);
  // A bot's reply that took steps, in a chat with that bot; the server decides whose it is.
  const showReplay =
    sent &&
    !readOnly &&
    !inGroup &&
    message.role === "bot" &&
    Boolean(message.runId) &&
    message.blocks.some((block) => block.kind === "steps");
  // The menu keeps its entries while only a save's state changes; a press runs the latest save.
  const saves = useRef({ regenerate, pin });
  saves.current = { regenerate, pin };
  const text = canEdit ? messageText(message) : "";
  const confirmed = confirmedFor(revisable, messageId);
  // A reply a backup wrote names it, quietly, first in the message's menu.
  const backup = sent ? revisable?.backupReplies?.[messageId] : undefined;
  return useMemo(() => {
    const actions: DozoMessageAction[] = [];
    if (backup)
      actions.push({
        name: "dozoBackup",
        text: t`Answered by ${ph({ model: backup })}`,
        symbol: "info.circle",
        icon: "information-circle-outline",
        disabled: true,
        onPress: () => undefined,
      });
    if (canEdit)
      actions.push({
        name: "dozoEdit",
        text: t`Edit`,
        symbol: "pencil",
        icon: "create-outline",
        onPress: () => {
          editDrafts.set(messageId, { text, removes: editRemoves, confirmed });
          openEdit?.(threadId, messageId);
        },
      });
    if (canRegenerate)
      actions.push({
        name: "dozoRegenerate",
        text: t`Regenerate`,
        symbol: "arrow.clockwise",
        icon: "refresh-outline",
        onPress: () => {
          const run = () => saves.current.regenerate.run(confirmed);
          if (regenerateRemoves === null) run();
          else confirmRemoval(t, regenerateRemoves, run);
        },
      });
    if (showPin)
      actions.push({
        name: "dozoPin",
        text: pinned ? t`Unpin` : t`Pin`,
        symbol: pinned ? "pin.slash" : "pin",
        icon: pinned ? "pin" : "pin-outline",
        onPress: () => saves.current.pin.run(!pinned),
      });
    if (showReplay)
      actions.push({
        name: "dozoReplay",
        text: t`Share replay`,
        symbol: "film",
        icon: "film-outline",
        onPress: () => openReplay?.(messageId),
      });
    if (showReport)
      actions.push({
        name: "dozoReport",
        text: t`Report`,
        symbol: "exclamationmark.bubble",
        icon: "flag-outline",
        onPress: () => openReport?.(threadId, messageId),
      });
    if (sent && otherAuthor)
      actions.push({
        name: "dozoBlock",
        text: t`Block`,
        symbol: "hand.raised",
        icon: "hand-left-outline",
        // Asked first; the alert says it holds on this phone only.
        onPress: () =>
          Alert.alert(
            t`Block ${ph({ name: otherAuthor.name })}?`,
            t`Their messages are hidden on this phone.`,
            [
              { text: t`Cancel`, style: "cancel" },
              {
                text: t`Block`,
                style: "destructive",
                onPress: () => blockPerson(otherAuthor.id, threadId),
              },
            ],
          ),
      });
    return actions;
  }, [
    backup,
    canEdit,
    canRegenerate,
    editRemoves,
    regenerateRemoves,
    confirmed,
    showPin,
    pinned,
    showReplay,
    showReport,
    otherAuthor,
    text,
    threadId,
    messageId,
    t,
  ]);
}
