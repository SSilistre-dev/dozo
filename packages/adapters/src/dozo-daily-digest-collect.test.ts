import type { PrismaClient } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { collectDozoDigest } from "./dozo-daily-digest-collect.js";

it("reads from the moment itself when its local day cannot be written as a date", async () => {
  const groupBy = vi.fn(async (_args: unknown): Promise<unknown[]> => []);
  const findMany = vi.fn(async (_args: unknown): Promise<unknown[]> => []);
  const prisma = { run: { groupBy }, routine: { findMany } } as unknown as PrismaClient;
  // Year 10000 has five digits, which the date reader behind the day's edges does not accept.
  const at = new Date("+010000-06-15T12:00:00Z");

  const content = await collectDozoDigest(prisma, {
    userId: "user-1",
    spaceId: "space-1",
    at,
    timeZone: "UTC",
    digestRoutineId: "digest-1",
  });

  expect(content).toEqual({ yesterday: [], waiting: [], today: [] });
  const finished = groupBy.mock.calls[0]?.[0] as { where: Record<string, unknown> };
  expect(finished.where).toMatchObject({ createdAt: { gte: at, lt: at } });
  const due = findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> };
  expect(due.where).toMatchObject({ nextRunAt: { gte: at, lt: at } });
});
