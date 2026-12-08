export type QueuedAction = "edit" | "send" | "up" | "down" | "remove";

/** What a queued message's menu offers: a move only where there is a place to move to. */
export function queuedActions(index: number, count: number): QueuedAction[] {
  return [
    "edit",
    "send",
    ...(index > 0 ? (["up"] as const) : []),
    ...(index < count - 1 ? (["down"] as const) : []),
    "remove",
  ];
}

/** The send order after moving one message a place up or down; null when it cannot move. */
export function moveQueued(ids: readonly string[], id: string, by: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  next[from] = ids[to]!;
  next[to] = id;
  return next;
}

export type QueuedChange =
  | { kind: "edit"; id: string; text: string }
  | { kind: "send"; id: string }
  | { kind: "remove"; id: string }
  | { kind: "order"; ids: string[] };

/** The rpc a change to the queue of a bot's chat makes. */
export function queuedCall(botId: string, change: QueuedChange) {
  switch (change.kind) {
    case "edit":
      return ["dozoQueue/editQueued", { id: change.id, text: change.text }] as const;
    case "send":
      return ["dozoQueue/sendQueuedNow", { id: change.id }] as const;
    case "remove":
      return ["dozoQueue/removeQueued", { id: change.id }] as const;
    case "order":
      return ["dozoQueue/reorderQueued", { botId, ids: change.ids }] as const;
  }
}
