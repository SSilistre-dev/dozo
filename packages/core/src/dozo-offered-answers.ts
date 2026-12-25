type Card = {
  kind: string;
  status?: string;
  approvalEffectId?: string;
  actions?: readonly { id: string }[];
};

type OfferedSnapshot<M> = {
  messages: M[];
  run?: { id: string; userId?: string } | null;
  activeRuns?: readonly { id: string; userId?: string }[];
  othersCardAnswers?: readonly string[];
  othersDenyOnly?: readonly string[];
  othersPayments?: readonly string[];
};

/**
 * The chat's messages with each open card of another member's run offering only the answers the
 * server takes from this viewer (the snapshot's othersCardAnswers, dozo-thread-snapshot.ts): a
 * Space's owner never sees Always allow, another lasting choice or an edit the server would
 * refuse. A card the snapshot names in othersDenyOnly (a saved card's use or a payment) is marked
 * `denyOnly`: the views and a bulk answer offer only its Deny, and say why (`payment` when the
 * snapshot names it in othersPayments, else `action`). The cards read `answersOnly` and offer no editor.
 * Reached through the chat views' brand rules (brand.json).
 */
export function dozoOfferedAnswers<M extends { runId?: string | null; blocks: readonly Card[] }>(
  snapshot: OfferedSnapshot<M> | null | undefined,
  viewerId?: string,
): M[] | undefined {
  const answers = snapshot?.othersCardAnswers;
  if (!snapshot || !answers || !viewerId) return snapshot?.messages;
  const runs = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  const othersRunIds = new Set(runs.filter((run) => run.userId !== viewerId).map((run) => run.id));
  return snapshot.messages.map((message) => {
    if (!message.runId || !othersRunIds.has(message.runId)) return message;
    const blocks = message.blocks.map((block) =>
      block.kind === "ask" && block.status !== "answered" && block.actions
        ? {
            ...block,
            actions: block.actions.filter((action) => answers.includes(action.id)),
            // Still an approval card (isApprovalAskBlock needs Allow); the views hide its Allow.
            ...(block.approvalEffectId && snapshot.othersDenyOnly?.includes(block.approvalEffectId)
              ? {
                  denyOnly: snapshot.othersPayments?.includes(block.approvalEffectId)
                    ? "payment"
                    : "action",
                }
              : {}),
            // Nor an edit of the draft or the instructions: the server takes only these answers.
            answersOnly: true,
          }
        : block,
    );
    return { ...message, blocks };
  });
}
