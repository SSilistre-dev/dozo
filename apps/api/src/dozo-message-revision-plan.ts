import { listPiCatalog } from "@rakazo/adapters";
import type { DozoRevisable, MessageBlock } from "@rakazo/contracts";
import { callIdFromClientNonce, messagingChannelId } from "@rakazo/core";

// Which messages of a direct chat can change: the turns, the rules that walk them and what a
// client is told (dozo-message-revision.ts).

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);

type Said = {
  id: string;
  /** Only words: no file, picture, card or anything else a removal would leave behind. */
  textOnly: boolean;
  /** Another member pinned it: their own record, which a rewind must not take. */
  pinnedByOthers: boolean;
  /** The caller pinned it. */
  pinnedByCaller: boolean;
};

/** One person turn of a direct chat and everything that answered it. */
export interface RevisionTurn {
  message: Said & {
    seq: number;
    authorUserId: string | null;
    clientNonce: string | null;
    blocks: MessageBlock[];
    intact: boolean;
  };
  /** The runs started from that message, newest first: earlier ones were edited or regenerated. */
  runs: Array<{
    id: string;
    taskPrompt: string;
    status: string;
    trigger: string;
    userId: string;
    mirrored: boolean;
  }>;
  /** The messages after it up to the next person turn, oldest first. */
  replies: Array<Said & { role: string; runId: string | null }>;
  /** Those runs that may have acted outside the chat. */
  actions: number;
}

/** A chat's newest person turns, newest first. */
export interface RevisionHistory {
  /** Messages up to here are in the compaction summary and can no longer change. */
  compactedUpToSeq: number | null;
  /** Any run of the chat still working or waiting. */
  busy: boolean;
  /**
   * The Space's memory learns from each finished turn and can only forget a whole chat, so a turn
   * it may hold cannot be taken back.
   */
  learnsTurns: boolean;
  turns: RevisionTurn[];
  /** The chat's newest message: the last a change removes when it removes any. */
  lastMessageId: string | null;
}

export interface RevisionTarget {
  kind: Revision["kind"];
  messageId: string;
  turn: RevisionTurn;
  run: RevisionTurn["runs"][number];
  /** Going back to it also removes later turns, which the person confirms first. */
  earlier: boolean;
  /** How many messages the change removes. */
  removes: number;
}

/**
 * Which messages can change: the caller's own messages (Edit) and the bot's reply that ends each
 * of their turns (Regenerate), going back from the newest turn. Changing one removes everything
 * after its message, so every turn from there on must be wholly the caller's and the bot's own
 * conversation: their own words from the app (not a chat app, which already holds the reply, and
 * not a spoken call), outside the compaction summary, answered in words only by finished runs of
 * their own that did nothing outside the chat, with nothing another member pinned. The first turn
 * that is not stops the walk. A message of theirs that started no run and got no reply (a
 * reaction) goes with a rewind but offers nothing.
 */
export function planRevision(history: RevisionHistory | null, userId: string): RevisionTarget[] {
  if (!history || history.busy || history.learnsTurns) return [];
  const targets: RevisionTarget[] = [];
  let later = 0;
  for (const [index, turn] of history.turns.entries()) {
    if (!quietTurn(turn, history.compactedUpToSeq, userId)) break;
    const run = turn.runs[0];
    const { message, replies } = turn;
    const removes = later + replies.length;
    const earlier = index > 0;
    if (run && message.blocks.length > 0 && message.textOnly)
      targets.push({ kind: "edit", messageId: message.id, turn, run, earlier, removes });
    const reply = replies.at(-1);
    if (run && reply)
      targets.push({ kind: "regenerate", messageId: reply.id, turn, run, earlier, removes });
    // Going further back removes this message too.
    if (!message.textOnly || message.pinnedByOthers) break;
    later = removes + 1;
  }
  return targets;
}

/**
 * The revisable answer with the chat's replies a backup wrote, each named by the model's name in
 * the catalog, else its id.
 */
export function withBackupReplies(
  revisable: DozoRevisable,
  replies: ReadonlyArray<{ messageId: string; provider: string; modelId: string }>,
): DozoRevisable {
  if (!replies.length) return revisable;
  const catalog = listPiCatalog();
  const name = (provider: string, modelId: string) =>
    catalog.find((entry) => entry.provider === provider && entry.id === modelId)?.label ?? modelId;
  return {
    ...revisable,
    backupReplies: Object.fromEntries(
      replies.map((reply) => [reply.messageId, name(reply.provider, reply.modelId)]),
    ),
  };
}

/**
 * The newest turn's messages in the two fields every client reads, older ones only when any, and
 * for every message named what changing it removes, which the client sends back as confirmed.
 */
export function revisableOf(
  targets: readonly RevisionTarget[],
  lastMessageId: string | null,
): DozoRevisable {
  const newest = (kind: Revision["kind"]) =>
    targets.find((target) => target.kind === kind && !target.earlier)?.messageId ?? null;
  const older = targets.filter((target) => target.earlier);
  const ids = (kind: Revision["kind"]) =>
    older.filter((target) => target.kind === kind).map((target) => target.messageId);
  const revisable: DozoRevisable = {
    editMessageId: newest("edit"),
    regenerateMessageId: newest("regenerate"),
  };
  if (targets.length === 0) return revisable;
  const edit = ids("edit");
  const regenerate = ids("regenerate");
  return {
    ...revisable,
    ...(edit.length > 0 ? { earlierEditMessageIds: edit } : {}),
    ...(regenerate.length > 0 ? { earlierRegenerateMessageIds: regenerate } : {}),
    removedCounts: Object.fromEntries(targets.map((target) => [target.messageId, target.removes])),
    lastMessageId,
  };
}

function quietTurn(turn: RevisionTurn, compactedUpToSeq: number | null, userId: string): boolean {
  const { message, runs, replies } = turn;
  if (message.authorUserId !== userId || turn.actions > 0) return false;
  if (
    !message.intact ||
    messagingChannelId(message.blocks) ||
    callIdFromClientNonce(message.clientNonce)
  )
    return false;
  if (compactedUpToSeq !== null && message.seq <= compactedUpToSeq) return false;
  const ownRun = (run: RevisionTurn["runs"][number]) =>
    run.userId === userId &&
    run.trigger === "user" &&
    !run.mirrored &&
    TERMINAL_RUN_STATUSES.has(run.status);
  if (!runs.every(ownRun)) return false;
  // The newest run wrote every reply; earlier runs are the ones an edit or regenerate replaced.
  const run = runs[0];
  return replies.every(
    (reply) =>
      reply.role === "bot" &&
      run !== undefined &&
      reply.runId === run.id &&
      reply.textOnly &&
      !reply.pinnedByOthers,
  );
}

export type Revision = { kind: "edit"; text: string } | { kind: "regenerate" };
