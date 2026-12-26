import type { ActionApprovalRule } from "@rakazo/contracts";
import { isApprovalAskBlock } from "./runs/action-approval.js";
import { approvalRuleEffectChoices } from "./runs/approval/approval-rule-settings.js";

/** What one press does to several approval cards: the card's own answers, never a new one. */
export type DozoBulkAnswer = "allow" | "always" | "deny";

/** What became of one item of a batch. */
export type DozoEachResult = "done" | "skipped" | "closed" | "refused" | "failed";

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
  emailRecipients?: unknown;
  /** Another member's card this viewer may only deny, and why (dozo-offered-answers.ts). */
  denyOnly?: "payment" | "action";
};

type Message = { id: string; runId?: string | null; blocks: readonly Block[] };

/**
 * The server's labels on the user's-computer approval, whose "allow" covers the whole Space, so it
 * is not an "Allow once" (the same labels as the web card's).
 */
const SPACE_WIDE_ALLOW = ["Allow in this space", "Allow for this chat"];

/**
 * The pending approval cards several of which can be answered at once, each with the answers it
 * offers this viewer. Only plain approvals: a draft, an instruction, settings or routine change, or
 * an email to someone new is read on its own card. A card offers only its own actions: on another member's card, once
 * `dozoOfferedAnswers` has filtered it, only the answers the server takes from this viewer.
 */
export function dozoBulkApprovalCards<M extends Message>(
  messages: readonly M[],
  answerable?: ReadonlySet<string>,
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
        !candidate.routineUpdate &&
        !candidate.emailRecipients,
    );
    if (!block) return [];
    // An approval card always offers allow and deny (isApprovalAskBlock).
    const actions = block.actions!;
    const answers: DozoBulkAnswer[] = [];
    if (
      !block.denyOnly &&
      !SPACE_WIDE_ALLOW.includes(actions.find((action) => action.id === "allow")!.label)
    )
      answers.push("allow");
    if (actions.some((action) => action.id === "always")) answers.push("always");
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

/** The answers every one of the chosen cards takes: the only ones one press may give them all. */
export function dozoCommonAnswers(
  cards: readonly { id: string; answers: readonly DozoBulkAnswer[] }[],
  ids: readonly string[],
): DozoBulkAnswer[] {
  const chosen = cards.filter((card) => ids.includes(card.id));
  return (chosen[0]?.answers ?? []).filter((answer) =>
    chosen.every((card) => card.answers.includes(answer)),
  );
}

/**
 * Runs `run` on each item that `offered` accepts, one after another, and says what became of each.
 * An item that does not offer the action is skipped, one the server says is no longer waiting
 * (answered first elsewhere) is closed, one still waiting whose answer the server refused (not
 * this person's to give that way) is refused, and any other failure stays with its item: the rest
 * still run.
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
      const code = (error as { code?: unknown } | null)?.code;
      results.push(code === "CONFLICT" ? "closed" : code === "FORBIDDEN" ? "refused" : "failed");
    }
  }
  return results;
}

/** How many of a batch ended each way. */
export function dozoEachCounts(results: readonly DozoEachResult[]) {
  const counts = { done: 0, skipped: 0, closed: 0, refused: 0, failed: 0 };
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
