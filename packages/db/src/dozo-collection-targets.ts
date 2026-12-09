import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";

/**
 * A relation field may only point at a collection its author can see in the same Space. Upstream
 * stores `targetCollectionId` as sent, so without this a member could save another Space's
 * collection id into theirs and read it back. An anchored rule calls it before a collection's
 * fields are written; `visible` is upstream's own visibility filter for the author.
 */
export async function dozoCheckCollectionTargets(
  prisma: Pick<PrismaClient, "collection">,
  visible: Prisma.CollectionWhereInput,
  fields: readonly { targetCollectionId?: string }[] | undefined,
): Promise<void> {
  const ids = [...new Set((fields ?? []).flatMap((field) => field.targetCollectionId ?? []))];
  if (ids.length === 0) return;
  const found = await prisma.collection.count({ where: { ...visible, id: { in: ids } } });
  if (found !== ids.length) throw new ClientError("NOT_FOUND", "Collection not found");
}
