import type { ComponentProps } from "react";
import { DozoBulkApprovals } from "../../components/messages/dozo-bulk-approvals";
import { Transcript as UpstreamTranscript } from "./chat/transcript";

/**
 * The chat's transcript, where several waiting approval cards can be answered at once. Its cards
 * already offer only the answers the server takes from the viewer (dozoOfferedAnswers in the
 * transcript view). Reached through the shell's import (brand.json).
 */
export function Transcript(props: ComponentProps<typeof UpstreamTranscript>) {
  const { onAnswer } = props;
  return (
    <DozoBulkApprovals
      messages={props.transcript.messages}
      answerable={props.answerableAskIds}
      answer={(message, answer) => onAnswer(message, answer)}
    >
      <UpstreamTranscript {...props} />
    </DozoBulkApprovals>
  );
}
