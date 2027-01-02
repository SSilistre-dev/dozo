import type { Prisma } from "@rakazo/db";
import { holdSharedSpace, sharedSpaceFull } from "@rakazo/db";
import type { meetingTranscriptArtifact } from "./meeting-transcript.js";

/**
 * Whether a meeting's transcript may still become a shared file. The transcript itself always stays
 * on the meeting; only its file is left out when the plan's shared space is full.
 */
export async function hasRoomForTranscript(
  prisma: Parameters<typeof sharedSpaceFull>[0],
  spaceId: string,
): Promise<boolean> {
  return !(await sharedSpaceFull(prisma, spaceId));
}

/**
 * Adds a meeting's transcript as a file its Space shares, in the meeting's own transaction, and holds
 * it to the plan's shared space, so writes running together cannot pass it. None when the meeting
 * already has its file: nothing was added, so nothing is held.
 */
export async function addTranscriptFile(
  tx: Prisma.TransactionClient,
  file: ReturnType<typeof meetingTranscriptArtifact>,
) {
  const [saved] = await tx.artifact.createManyAndReturn({
    data: file,
    skipDuplicates: true,
    select: { id: true, name: true, mimeType: true, size: true },
  });
  if (saved) await holdSharedSpace(tx, file.spaceId);
  return saved;
}
