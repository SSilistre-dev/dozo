import { useLingui } from "@lingui/react/macro";
import type { DozoBulkAnswer } from "@rakazo/core";
import {
  answerableAskMessageIds,
  dozoAnswerCards,
  dozoBulkApprovalCards,
  dozoCommonAnswers,
  dozoOfferedAnswers,
} from "@rakazo/core";
import { useMemo, useState } from "react";
import type { MobileMessage, MobileSnapshot } from "../../lib/api/mobile-types";
import { useSave } from "../../lib/query/query";
import { DozoBulkSheet, dozoBulkAlert } from "../dozo-bulk-sheet";
import { NativeActionButton } from "../native/native-action-button";

/**
 * Above the composer while several approval cards wait on this person: opens them in one sheet to
 * answer together, with only the answers every chosen card offers (on another member's card the
 * answers the server takes, dozoOfferedAnswers). Each card is still answered on its own through
 * `answer`, the call its own buttons make, so the server checks every one. The sheet belongs to
 * `chat`: a link that opens another chat on the same screen leaves it behind.
 */
export function DozoBulkApprovals({ chat, ...props }: Props & { chat: string }) {
  return <ChatApprovals key={chat} {...props} />;
}

type Props = {
  snap: MobileSnapshot | null;
  userId: string;
  readOnly: boolean;
  answer: (message: MobileMessage, answer: string) => Promise<unknown>;
};

function ChatApprovals({ snap, userId, readOnly, answer }: Props) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const cards = useMemo(() => {
    if (!snap || readOnly) return [];
    return dozoBulkApprovalCards(
      dozoOfferedAnswers(snap, userId) ?? [],
      answerableAskMessageIds(snap, userId),
    );
  }, [snap, userId, readOnly]);
  const save = useSave({
    save: ({ choice, ids }: { choice: DozoBulkAnswer; ids: string[] }) =>
      dozoAnswerCards(cards, ids, choice, answer),
    onSaved: (results) => {
      setOpen(false);
      dozoBulkAlert(results);
    },
  });
  // Answered elsewhere: nothing is left to choose from.
  if (open && cards.length === 0) setOpen(false);
  if (cards.length < 2 && !open) return null;
  const offers = (choice: DozoBulkAnswer) => (ids: readonly string[]) =>
    dozoCommonAnswers(cards, ids).includes(choice);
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
          rows={cards}
          choices={[
            { id: "allow", label: t`Allow once`, offered: offers("allow") },
            { id: "always", label: t`Always allow`, offered: offers("always") },
            { id: "deny", label: t`Deny`, offered: offers("deny") },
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
