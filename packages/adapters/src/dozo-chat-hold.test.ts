import type * as Db from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ parked: vi.fn(), lock: vi.fn(), hold: vi.fn() }));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  readParkedRunIds: db.parked,
  lockRunChat: db.lock,
  holdParkedRunForChat: db.hold,
}));

import type { ChatHold } from "./dozo-chat-hold.js";
import { afterChatHold, holdForChat, parkedRunIds } from "./dozo-chat-hold.js";
import { CHAT_WAIT_MS } from "./runs/lifecycle/chat-wait.js";

const tx = { tx: true } as never;
const now = new Date("2026-11-20T12:00:00.000Z");
const fresh = { id: "run-1", status: "queued", startedAt: null };
const woken = { id: "run-1", status: "queued", startedAt: new Date("2026-11-20T09:00:00.000Z") };

beforeEach(() => {
  db.parked.mockReset();
  db.lock.mockReset().mockResolvedValue(undefined);
  db.hold.mockReset().mockResolvedValue(undefined);
});

describe("parkedRunIds", () => {
  it("is the bot's runs that wait for an account, and none when they cannot be read", async () => {
    db.parked.mockResolvedValueOnce(["run-2"]).mockRejectedValueOnce(new Error("down"));
    expect(await parkedRunIds({} as never, "bot-1", now)).toEqual(["run-2"]);
    expect(await parkedRunIds({} as never, "bot-1", now)).toEqual([]);
  });
});

describe("holdForChat", () => {
  it("asks nothing for a run that starts fresh and waits for no chat", async () => {
    expect(await holdForChat(tx, fresh, now, {}, {})).toBe(false);
    expect(db.lock).not.toHaveBeenCalled();
    expect(db.hold).not.toHaveBeenCalled();
  });

  it("takes the chat's lock for a run that waits for its chat, and holds nothing", async () => {
    expect(await holdForChat(tx, fresh, now, { thread: {} }, {})).toBe(false);
    expect(db.lock).toHaveBeenCalledWith(tx, "run-1");
    expect(db.hold).not.toHaveBeenCalled();
  });

  it("holds a run waking from an account wait while its chat is busy, under the lock", async () => {
    db.hold.mockResolvedValue({ spaceId: "space-1" });
    const hold: ChatHold = {};
    expect(await holdForChat(tx, woken, now, {}, hold)).toBe(true);
    const until = new Date(now.getTime() + CHAT_WAIT_MS);
    expect(db.lock).toHaveBeenCalledWith(tx, "run-1");
    expect(db.hold).toHaveBeenCalledWith(tx, "run-1", now, until);
    expect(hold).toEqual({ until, spaceId: "space-1" });
  });

  it("lets it start when nothing holds it, and fails when the hold cannot be read", async () => {
    expect(await holdForChat(tx, woken, now, {}, {})).toBe(false);
    db.hold.mockRejectedValue(new Error("down"));
    await expect(holdForChat(tx, woken, now, {}, {})).rejects.toThrow("down");
  });
});

describe("afterChatHold", () => {
  it("wakes a held run at its new time and tells its chat, and does nothing otherwise", async () => {
    const deps = {
      jobs: { enqueue: vi.fn(async (_job: object) => undefined) },
      events: { publishSpaceChange: vi.fn(async () => undefined) },
    };
    await afterChatHold(deps, "run-1", {});
    expect(deps.jobs.enqueue).not.toHaveBeenCalled();
    const until = new Date(now.getTime() + CHAT_WAIT_MS);
    await afterChatHold(deps, "run-1", { until, spaceId: "space-1" });
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { runId: "run-1" }, availableAt: until }),
    );
    expect(deps.events.publishSpaceChange).toHaveBeenCalledWith("space-1", "runs");
  });
});
