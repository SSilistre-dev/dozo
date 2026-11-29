import type * as Db from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ parked: vi.fn(), hold: vi.fn() }));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  readParkedRunIds: db.parked,
  holdParkedRunForChat: db.hold,
}));

import { holdParkedRun, parkedRunIds } from "./dozo-chat-hold.js";

const prisma = {} as never;
const now = new Date("2026-11-20T12:00:00.000Z");
const WAIT = 5 * 60_000;

function deps() {
  return {
    prisma,
    jobs: { enqueue: vi.fn(async (_job: object) => undefined) },
    events: { publishSpaceChange: vi.fn(async () => undefined) },
  };
}

beforeEach(() => {
  db.parked.mockReset();
  db.hold.mockReset();
});

describe("parkedRunIds", () => {
  it("is the bot's waiting runs, and none when they cannot be read", async () => {
    db.parked.mockResolvedValueOnce(["run-1"]).mockRejectedValueOnce(new Error("down"));
    expect(await parkedRunIds(prisma, "bot-1")).toEqual(["run-1"]);
    expect(await parkedRunIds(prisma, "bot-1")).toEqual([]);
  });
});

describe("holdParkedRun", () => {
  it("moves the wake on and tells the chat when another run works there", async () => {
    db.hold.mockResolvedValue({ spaceId: "space-1" });
    const held = deps();
    expect(await holdParkedRun(held, "run-1", now, WAIT)).toBe(true);
    const until = new Date(now.getTime() + WAIT);
    expect(db.hold).toHaveBeenCalledWith(prisma, "run-1", until);
    expect(held.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { runId: "run-1" }, availableAt: until }),
    );
    expect(held.events.publishSpaceChange).toHaveBeenCalledWith("space-1", "runs");
  });

  it("lets the claim go on when nothing holds it, or the hold cannot be read", async () => {
    const free = deps();
    db.hold.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("down"));
    expect(await holdParkedRun(free, "run-1", now, WAIT)).toBe(false);
    expect(await holdParkedRun(free, "run-1", now, WAIT)).toBe(false);
    expect(free.jobs.enqueue).not.toHaveBeenCalled();
  });
});
