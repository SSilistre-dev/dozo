import type { ThreadMessage } from "@rakazo/contracts";
import { attachmentKindForMimeType, inferAttachmentMimeType } from "@rakazo/core";
import { useEffect, useRef } from "react";
import type { PendingSend as UpstreamPendingSend } from "./pending-send";
import { withPendingSends as upstreamWithPendingSends } from "./pending-send";

export { newestMessageSeq, withoutDeliveredSends } from "./pending-send";

/** A file a pending send carries, shown in its message while it uploads. */
export type PendingSendAttachment = {
  /** The composer attachment it came from, hidden from the composer while it is in flight. */
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** A picture's own object URL, held by the send and released once the send is gone. */
  src?: string;
};

export type PendingSend = UpstreamPendingSend & { attachments?: PendingSendAttachment[] };

const PENDING_ARTIFACT = "pending:";

/** The id a pending message's file block carries: never a stored artifact, never fetched. */
export function isPendingArtifactId(artifactId: string) {
  return artifactId.startsWith(PENDING_ARTIFACT);
}

/** The local picture behind a pending image block, or null for any other artifact. */
export function pendingArtifactSrc(artifactId: string): string | null {
  const src = isPendingArtifactId(artifactId) ? artifactId.slice(PENDING_ARTIFACT.length) : "";
  return src.startsWith("blob:") ? src : null;
}

/** What a send's files look like in its message before they are stored. */
export function pendingSendAttachments(
  attachments: readonly { id: string; file: File; previewUrl?: string }[],
): PendingSendAttachment[] {
  return attachments.map(({ id, file, previewUrl }) => ({
    id,
    name: file.name,
    mimeType: inferAttachmentMimeType(file.name, file.type) ?? file.type,
    size: file.size,
    ...(previewUrl ? { src: URL.createObjectURL(file) } : {}),
  }));
}

function blockFor(attachment: PendingSendAttachment) {
  const { name, mimeType, size, src } = attachment;
  if (src && attachmentKindForMimeType(mimeType) === "image")
    return { kind: "image" as const, artifactId: `${PENDING_ARTIFACT}${src}`, mimeType, name };
  return {
    kind: "file" as const,
    artifactId: `${PENDING_ARTIFACT}${attachment.id}`,
    mimeType,
    name,
    size,
  };
}

/** Upstream's pending rows, with the files a send carries shown after its words. */
export function withPendingSends(
  messages: ThreadMessage[],
  pending: readonly PendingSend[],
  threadKey: string | undefined,
  threadId: string | undefined,
  meId: string | undefined,
): ThreadMessage[] {
  const shown = upstreamWithPendingSends(messages, pending, threadKey, threadId, meId);
  if (shown === messages) return shown;
  const files = new Map(
    pending.map((send) => [`${PENDING_ARTIFACT}${send.clientNonce}`, send.attachments]),
  );
  return shown.map((message) => {
    const attachments = files.get(message.id);
    if (!attachments?.length) return message;
    const words = message.blocks.filter((block) => block.kind !== "text" || block.text);
    return { ...message, blocks: [...words, ...attachments.map(blockFor)] };
  });
}

/** The composer's files without those a send in flight carries; a failed send gives them back. */
export function withoutSendingAttachments<T extends { id: string }>(
  attachments: T[],
  pending: readonly PendingSend[],
): T[] {
  const sending = new Set(
    pending.flatMap((send) =>
      send.acceptedSeq === undefined ? (send.attachments ?? []).map(({ id }) => id) : [],
    ),
  );
  return sending.size ? attachments.filter(({ id }) => !sending.has(id)) : attachments;
}

/** Releases a pending send's pictures once it leaves the list, and all of them on unmount. */
export function usePendingSendPictures(pending: readonly PendingSend[]) {
  const held = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set(
      pending.flatMap((send) => (send.attachments ?? []).flatMap(({ src }) => (src ? [src] : []))),
    );
    for (const src of held.current) if (!now.has(src)) URL.revokeObjectURL(src);
    held.current = now;
  }, [pending]);
  useEffect(
    () => () => {
      for (const src of held.current) URL.revokeObjectURL(src);
      held.current.clear();
    },
    [],
  );
}
