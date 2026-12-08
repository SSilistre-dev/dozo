import { useLingui } from "@lingui/react/macro";
import type { DozoBulkAnswer } from "@rakazo/core";
import { answerableAskMessageIds, dozoBulkApprovalCards, dozoEach } from "@rakazo/core";
import { useMemo, useState } from "react";
import type { MobileMessage, MobileSnapshot } from "../../lib/api/mobile-types";
import { useSave } from "../../lib/query/query";
import { DozoBulkSheet, dozoBulkAlert } from "../dozo-bulk-sheet";
import { NativeActionButton } from "../native/native-action-button";

/**
 * Above the composer while several approval cards wait on this person: opens them in one sheet to
 * answer together. Each card is still answered on its own through `answer`, the call its own
 * buttons make, so the server checks every one; "Always allow" only on the person's own runs.
 */
export function DozoBulkApprovals({
  snap,
  userId,
  readOnly,
  answer,
}: {
  snap: MobileSnapshot | null;
  userId: string;
  readOnly: boolean;
  answer: (message: MobileMessage, answer: string) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const cards = useMemo(() => {
    if (!snap || readOnly) return [];
    const runs = snap.activeRuns ?? (snap.run ? [snap.run] : []);
    const own = new Set(runs.filter((run) => run.userId === userId).map((run) => run.id));
    return dozoBulkApprovalCards(snap.messages, answerableAskMessageIds(snap, userId), own);
  }, [snap, userId, readOnly]);
  const save = useSave({
    save: ({ choice, ids }: { choice: DozoBulkAnswer; ids: string[] }) =>
      dozoEach(
        cards.filter((card) => ids.includes(card.id)),
        (card) => card.answers.includes(choice),
        (card) => answer(card.message, choice),
      ),
    onSaved: (results) => {
      setOpen(false);
      dozoBulkAlert(results);
    },
  });
  if (cards.length < 2 && !open) return null;
  const offers = (choice: DozoBulkAnswer) => (id: string) =>
    cards.some((card) => card.id === id && card.answers.includes(choice));
  return (
    <>
      <NativeActionButton
        label={t`Answer several`}
        prominence="secondary"
        size="compact"
        style={{ alignSelf: "center", marginBottom: 8 }}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <DozoBulkSheet
          rows={cards.map((card) => ({ id: card.id, title: card.label, detail: card.detail }))}
          choices={[
            { id: "allow", title: t`Allow once`, offered: offers("allow") },
            { id: "always", title: t`Always allow`, offered: offers("always") },
            { id: "deny", title: t`Deny`, offered: offers("deny") },
          ]}
          menuTitle={t`Answer`}
          busy={save.pending}
          onRun={(choice, ids) => save.run({ choice: choice as DozoBulkAnswer, ids })}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
