import type { ThreadSnapshot } from "@rakazo/contracts";
import type { ComponentProps } from "react";
import { useMemo } from "react";
import { DozoBulkApprovals } from "../../components/messages/dozo-bulk-approvals";
import { Transcript as UpstreamTranscript } from "./chat/transcript";

/**
 * The chat's transcript, where several waiting approval cards can be answered at once. "Always
 * allow" is offered only on the cards of the viewer's own runs, the ones the server lets them save
 * a rule from. Reached through the shell's import (brand.json).
 */
export function Transcript({
  dozoSnapshot,
  ...props
}: ComponentProps<typeof UpstreamTranscript> & {
  dozoSnapshot?: Pick<ThreadSnapshot, "activeRuns" | "run"> | null;
}) {
  const { meId, onAnswer } = props;
  const ownRunIds = useMemo(() => {
    const runs = dozoSnapshot?.activeRuns ?? (dozoSnapshot?.run ? [dozoSnapshot.run] : []);
    return new Set(runs.filter((run) => meId && run.userId === meId).map((run) => run.id));
  }, [dozoSnapshot, meId]);
  return (
    <DozoBulkApprovals
      messages={props.transcript.messages}
      answerable={props.answerableAskIds}
      ownRunIds={ownRunIds}
      answer={(message, answer) => onAnswer(message, answer)}
    >
      <UpstreamTranscript {...props} />
    </DozoBulkApprovals>
  );
}
