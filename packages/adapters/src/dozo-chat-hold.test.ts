import { describe, expect, it } from "vitest";
import { startedRunHoldsChat } from "./dozo-chat-hold.js";

describe("startedRunHoldsChat", () => {
  it("holds the chat while the run works or waits a short while, not while it waits long", () => {
    const now = new Date("2026-11-20T12:00:00.000Z");
    expect(startedRunHoldsChat(now, 5 * 60_000)).toEqual({
      OR: [
        { status: { not: "queued" } },
        { wakeAt: null },
        { wakeAt: { lte: new Date("2026-11-20T12:05:00.000Z") } },
      ],
    });
  });
});
