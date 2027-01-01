import type { AdapterContext, ArtifactStore } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { AttachmentValidationError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { advisoryLock, ownerScopeLock, runAsTenant } from "@rakazo/db";

type Owner = Pick<Actor, "spaceId" | "userId">;
type Part = { id: string; storageKey: string };
type PendingPart = { uploadId: string; partNumber: number; storageKey: string; size: number };

/** A replacement keeps the row id. Delete only the version whose bytes were removed. */
export function dozoRemovedParts(snapshot: readonly Part[], removedIds: string[]) {
  return {
    id: { in: removedIds },
    OR: snapshot.map(({ id, storageKey }) => ({ id, storageKey })),
  };
}

/** A receipt can still be valid after a retry replaced its bytes and removal failed. */
export async function assertDozoCurrentParts(
  db: Pick<PrismaClient, "artifactUploadPart">,
  actor: Owner,
  uploadId: string,
  parts: readonly { partNumber: number; storageKey: string }[],
) {
  const rows = await db.artifactUploadPart.findMany({
    where: { uploadId, spaceId: actor.spaceId, userId: actor.userId },
    select: { partNumber: true, storageKey: true },
  });
  const current = new Map(rows.map((row) => [row.partNumber, row.storageKey]));
  if (parts.some((part) => current.get(part.partNumber) !== part.storageKey)) {
    throw new AttachmentValidationError("Invalid attachment upload part receipt.");
  }
}

/** Take the lock before the lookup, including when two first writes race on an empty slot. */
export async function dozoRetireUploadPart(
  tx: Prisma.TransactionClient,
  actor: Owner,
  uploadId: string,
  partNumber: number,
  storageKey: string,
) {
  await advisoryLock(tx, ownerScopeLock("artifact-upload-part", `${uploadId}:${partNumber}`));
  const old = await tx.artifactUploadPart.findUnique({
    where: { uploadId_partNumber: { uploadId, partNumber } },
    select: { spaceId: true, userId: true, storageKey: true, size: true },
  });
  if (!old) return null;
  if (old.spaceId !== actor.spaceId || old.userId !== actor.userId) {
    throw new AttachmentValidationError("Invalid attachment upload part.");
  }
  if (old.storageKey === storageKey) return null;

  // Keep a sweepable reference in the replacement transaction. A crash after commit or a
  // failed remove must leave the previous blob reachable without reusing the active slot.
  return rememberForSweep(tx, actor, {
    uploadId,
    partNumber,
    storageKey: old.storageKey,
    size: old.size,
  });
}

function rememberForSweep(
  db: Pick<PrismaClient, "artifactUploadPart">,
  actor: Owner,
  part: PendingPart,
) {
  const { uploadId, partNumber, storageKey, size } = part;
  const slot = { uploadId: `retired:${uploadId}:${storageKey}`, partNumber };
  const owner = { spaceId: actor.spaceId, userId: actor.userId, storageKey };
  return db.artifactUploadPart.upsert({
    where: { uploadId_partNumber: slot, ...owner },
    create: { ...slot, ...owner, size, expiresAt: new Date(0) },
    update: {},
    select: { id: true, uploadId: true, storageKey: true },
  });
}

export async function dozoRemoveUntrackedPart(
  deps: { prisma: PrismaClient; artifacts: ArtifactStore },
  actor: Owner,
  part: PendingPart,
  context: AdapterContext,
) {
  try {
    await deps.artifacts.remove(part.storageKey, context);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    await runAsTenant(actor, () => rememberForSweep(deps.prisma, actor, part));
  }
}

export async function dozoRemoveRetiredPart(
  deps: { prisma: PrismaClient; artifacts: ArtifactStore },
  actor: Owner,
  part: Part & { uploadId: string },
  context: AdapterContext,
) {
  await deps.artifacts.remove(part.storageKey, context);
  await runAsTenant(actor, () =>
    deps.prisma.artifactUploadPart.deleteMany({
      where: {
        id: part.id,
        uploadId: part.uploadId,
        storageKey: part.storageKey,
        spaceId: actor.spaceId,
        userId: actor.userId,
      },
    }),
  );
}
