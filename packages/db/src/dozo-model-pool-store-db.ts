import type { PrismaClient } from "./database/client.js";

/** The raw SQL half of the client the fork's model pool store reads and writes through. */
export type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;
