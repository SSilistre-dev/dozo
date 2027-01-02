import type { DozoAskBinding, DozoAskDraft } from "@rakazo/chat-ui/dozo-use-ask-questions";
import { DozoAskDrafts } from "@rakazo/chat-ui/dozo-use-ask-questions";
import type { MessageBlock, ThreadMessage } from "@rakazo/contracts";
import { dozoIsQuestionsCard } from "@rakazo/core";
import type { ComponentProps } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { VirtualizedTranscriptList } from "./chat/use-transcript-virtualizer";
import type { ArtifactTarget } from "./pages/artifact-open";
import { useQueryUserId } from "./query/query";
import { useBoundSpaceId } from "./query/space-rpc";

/** Own only this transcript's pending questions, including those outside the virtual window. */
export function DozoTranscriptList<T>({
  messages,
  answerable,
  meId,
  target,
  ...list
}: ComponentProps<typeof VirtualizedTranscriptList<T>> & {
  messages: ReadonlyMap<string, ThreadMessage>;
  answerable: ReadonlySet<string>;
  meId?: string;
  target: ArtifactTarget;
}) {
  const user = useQueryUserId();
  const space = useBoundSpaceId();
  const [drafts, setDrafts] = useState(() => new Map<string, DozoAskDraft>());
  // A row can unmount during Find. Only the transcript still holding its picks may show a failure.
  const active = useRef<typeof drafts | null>(null);
  useLayoutEffect(() => {
    active.current = drafts;
    return () => {
      active.current = null;
    };
  }, [drafts]);
  const { bindings, kept } = useMemo(() => {
    const bindings = new Map<Extract<MessageBlock, { kind: "ask" }>, DozoAskBinding>();
    const kept = new Map<string, DozoAskDraft>();
    for (const id of answerable) {
      const message = messages.get(id);
      message?.blocks.forEach((block, index) => {
        if (block.kind !== "ask" || block.status === "answered" || !dozoIsQuestionsCard(block))
          return;
        // Refetching can replace the block object. Only the same viewer, run and choices can reuse a draft.
        const key = JSON.stringify([
          user,
          space,
          meId,
          target,
          message.threadId,
          message.runId,
          id,
          index,
          block.questions,
        ]);
        const draft = drafts.get(key);
        if (draft) kept.set(key, draft);
        bindings.set(block, {
          draft,
          owns: (picked) => active.current?.get(key)?.picked === picked,
          update: (change) =>
            setDrafts((all) => {
              const before = all.get(key);
              const next = change(before);
              return next && next !== before ? new Map(all).set(key, next) : all;
            }),
        });
      });
    }
    return { bindings, kept };
  }, [drafts, messages, answerable, user, space, meId, target]);
  if (kept.size !== drafts.size) setDrafts(kept);
  return (
    <DozoAskDrafts value={bindings.size ? bindings : null}>
      <VirtualizedTranscriptList {...list} />
    </DozoAskDrafts>
  );
}
