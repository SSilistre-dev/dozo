import { useLingui } from "@lingui/react/macro";
import type { ThreadMessage } from "@rakazo/contracts";
import type { DozoBulkAnswer } from "@rakazo/core";
import { dozoAnswerCards, dozoBulkApprovalCards, dozoCommonAnswers } from "@rakazo/core";
import { Button } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { createContext, use, useMemo, useState } from "react";
import { useSave } from "../../lib/query/query";
import { DozoBulkDialog, dozoBulkToast } from "../dozo-bulk-dialog";

type Answer = (message: ThreadMessage, answer: DozoBulkAnswer) => Promise<unknown>;

/** The approval effect of the last of several cards waiting together, and what opens them. */
const Bulk = createContext<{ lastEffectId: string; open: () => void } | null>(null);

/**
 * Lets the person answer several waiting approval cards at once, with only the answers every chosen
 * card offers (on another member's card the answers the server takes, dozoOfferedAnswers). Each
 * card is still answered on its own through `answer`, the same call its own buttons make, so the
 * server checks every one.
 */
export function DozoBulkApprovals({
  messages,
  answerable,
  answer,
  children,
}: {
  messages: readonly ThreadMessage[];
  /** The messages whose cards this person may answer; all of them when left out. */
  answerable?: ReadonlySet<string>;
  answer: Answer;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const cards = useMemo(() => dozoBulkApprovalCards(messages, answerable), [messages, answerable]);
  const offers = (choice: DozoBulkAnswer) => (ids: readonly string[]) =>
    dozoCommonAnswers(cards, ids).includes(choice);
  const save = useSave({
    save: ({ choice, ids }: { choice: DozoBulkAnswer; ids: string[] }) =>
      dozoAnswerCards(cards, ids, choice, answer),
    onSaved: (results) => {
      setOpen(false);
      dozoBulkToast(results);
    },
  });
  // Answered elsewhere, or another chat opened: nothing is left to choose from.
  if (open && cards.length === 0) setOpen(false);
  const lastEffectId = cards.length > 1 ? cards.at(-1)!.approvalEffectId : "";
  const value = useMemo(() => ({ lastEffectId, open: () => setOpen(true) }), [lastEffectId]);
  return (
    <Bulk value={value}>
      {children}
      <DozoBulkDialog
        open={open}
        onOpenChange={setOpen}
        title={t`Approvals`}
        rows={cards}
        choices={[
          { id: "allow", label: t`Allow once`, offered: offers("allow") },
          { id: "always", label: t`Always allow`, offered: offers("always") },
          { id: "deny", label: t`Deny`, offered: offers("deny") },
        ]}
        busy={save.pending}
        onRun={(choice, ids) => save.run({ choice: choice as DozoBulkAnswer, ids })}
      />
    </Bulk>
  );
}

/** Under the last of several waiting approval cards: opens them together. */
export function DozoBulkApprovalsTrigger({ approvalEffectId }: { approvalEffectId?: string }) {
  const { t } = useLingui();
  const bulk = use(Bulk);
  if (!bulk?.lastEffectId || bulk.lastEffectId !== approvalEffectId) return null;
  return (
    <Button variant="outline" size="sm" className="mt-2" onClick={bulk.open}>
      {t`Answer several`}
    </Button>
  );
}
