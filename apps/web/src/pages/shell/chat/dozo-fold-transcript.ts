import type { ThreadSnapshot } from "@rakazo/contracts";
import { dozoOfferedAnswers, foldPeerReplies } from "@rakazo/core";

/** Reply pages and pending sends replace the message list, but the live run owns the card. */
export function dozoFoldTranscript(
  snapshot: ThreadSnapshot | null,
  meId: string | undefined,
  messages = snapshot?.messages,
) {
  const source =
    snapshot && messages && messages !== snapshot.messages ? { ...snapshot, messages } : snapshot;
  return foldPeerReplies(dozoOfferedAnswers(source, meId) ?? [], { includePeerReceipts: true });
}
