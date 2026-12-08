import type { ActionApprovalRule } from "@rakazo/contracts";
import { isApprovalAskBlock } from "./runs/action-approval.js";
import { approvalRuleEffectChoices } from "./runs/approval/approval-rule-settings.js";

/** What one press does to several approval cards: the card's own answers, never a new one. */
export type DozoBulkAnswer = "allow" | "always" | "deny";

/** What became of one item of a batch. */
export type DozoEachResult = "done" | "skipped" | "closed" | "failed";

type Block = {
  kind: string;
  status?: string;
  text?: string;
  detail?: string;
  approvalEffectId?: string;
  actions?: { id: string; label: string }[];
  outgoingDraft?: unknown;
  instructionUpdate?: unknown;
  settingsUpdate?: unknown;
  routineUpdate?: unknown;
};

type Message = { id: string; runId?: string | null; blocks: readonly Block[] };

/**
 * The server's labels on the user's-computer approval, whose "allow" covers the whole Space, so it
 * is not an "Allow once" (the same labels as the web card's).
 */
const SPACE_WIDE_ALLOW = new Set(["Allow in this space", "Allow for this chat"]);

/**
 * The pending approval cards several of which can be answered at once, each with the answers it
 * offers this viewer. Only plain approvals: a draft, an instruction, settings or routine change is
 * read on its own card. "Always" stays the run's member's own, so it is offered only on cards of
 * `ownRunIds` when they are known; the server refuses it to anyone else either way.
 */
export function dozoBulkApprovalCards<M extends Message>(
  messages: readonly M[],
  answerable?: ReadonlySet<string>,
  ownRunIds?: ReadonlySet<string>,
) {
  return messages.flatMap((message) => {
    if (!message.runId || (answerable && !answerable.has(message.id))) return [];
    const block = message.blocks.find(
      (candidate) =>
        candidate.status !== "answered" &&
        isApprovalAskBlock(candidate) &&
        !candidate.outgoingDraft &&
        !candidate.instructionUpdate &&
        !candidate.settingsUpdate &&
        !candidate.routineUpdate,
    );
    if (!block) return [];
    // An approval card always offers allow and deny (isApprovalAskBlock).
    const actions = block.actions!;
    const answers: DozoBulkAnswer[] = [];
    if (!SPACE_WIDE_ALLOW.has(actions.find((action) => action.id === "allow")!.label))
      answers.push("allow");
    if (
      actions.some((action) => action.id === "always") &&
      (!ownRunIds || ownRunIds.has(message.runId))
    )
      answers.push("always");
    answers.push("deny");
    return [
      {
        id: message.id,
        message,
        approvalEffectId: block.approvalEffectId!,
        label: block.text ?? "",
        detail: block.detail,
        answers,
      },
    ];
  });
}

/**
 * Runs `run` on each item that `offered` accepts, one after another, and says what became of each.
 * An item that does not offer the action is skipped, one the server says is no longer waiting
 * (answered first elsewhere, or not this person's to answer that way) is closed, and any other
 * failure stays with its item: the rest still run.
 */
export async function dozoEach<T>(
  items: readonly T[],
  offered: (item: T) => boolean,
  run: (item: T) => Promise<unknown>,
): Promise<DozoEachResult[]> {
  const results: DozoEachResult[] = [];
  for (const item of items) {
    if (!offered(item)) {
      results.push("skipped");
      continue;
    }
    try {
      await run(item);
      results.push("done");
    } catch (error) {
      results.push((error as { code?: unknown } | null)?.code === "CONFLICT" ? "closed" : "failed");
    }
  }
  return results;
}

/** How many of a batch ended each way. */
export function dozoEachCounts(results: readonly DozoEachResult[]) {
  const counts = { done: 0, skipped: 0, closed: 0, failed: 0 };
  for (const result of results) counts[result] += 1;
  return counts;
}

/** Whether one press over several approval rules acts on this rule: a removal always does. */
export function dozoApprovalRuleOffers(
  rule: ActionApprovalRule,
  choice: ActionApprovalRule["effect"] | "remove",
): boolean {
  return choice === "remove" || approvalRuleEffectChoices(rule).includes(choice);
}

/** The ids still selected that are still listed, in the list's order. */
export function dozoStillSelected(ids: readonly string[], selected: ReadonlySet<string>): string[] {
  return ids.filter((id) => selected.has(id));
}
