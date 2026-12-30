import type { Prisma } from "./generated/prisma/client.js";

type CopyTx = Pick<Prisma.TransactionClient, "collectionRecord" | "$executeRaw">;

export interface BoardCopy {
  id: string;
  spaceId: string;
  archivedAt: Date | null;
  dozoRevision: bigint;
  dozoRecordId: string | null;
  dozoRecordTime: Date | null;
}

/** Refresh only our last import. An edit on both sides gets a separate record instead. */
export async function refreshBoardCopy(
  tx: CopyTx,
  ticket: BoardCopy,
  collectionId: string,
  values: Prisma.InputJsonValue,
) {
  if (!ticket.dozoRecordId || !ticket.dozoRecordTime) return;
  const where = {
    id: ticket.dozoRecordId,
    spaceId: ticket.spaceId,
    collectionId,
    updatedAt: ticket.dozoRecordTime,
  };
  // A deleted row has no encryption context. Recheck the same version in the write.
  if (!(await tx.collectionRecord.findFirst({ where, select: { id: true } }))) return;
  const [refreshed] = await tx.collectionRecord.updateManyAndReturn({
    where,
    data: { values, archivedAt: ticket.archivedAt },
    select: { id: true, updatedAt: true },
  });
  return refreshed;
}

/** A concurrent comment increments the revision again and leaves the ticket pending. */
export async function markBoardCopy(
  tx: CopyTx,
  ticket: BoardCopy,
  record: { id: string; updatedAt: Date },
) {
  const marked = await tx.$executeRaw`
    UPDATE tickets
    SET "dozoCopied" = ${ticket.dozoRevision}, "dozoRecordId" = ${record.id},
        "dozoRecordTime" = ${record.updatedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
    WHERE id = ${ticket.id} AND "spaceId" = ${ticket.spaceId}
      AND "dozoCopied" < ${ticket.dozoRevision} AND "dozoRevision" >= ${ticket.dozoRevision}`;
  if (marked !== 1) throw new Error("The source ticket changed during import");
}
