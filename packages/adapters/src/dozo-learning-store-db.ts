// What the parts of the learning store share: its database handle and how many changes it keeps.
import type { PrismaClient } from "@rakazo/db";

export type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

/** The newest changes kept per bot; older ones stop counting as the review's own lines. */
export const CHANGES_KEPT = 100;
