import { expect, it } from "vitest";
import { moveQueued, queuedActions, queuedCall } from "./dozo-queued";

it("offers a move only where there is a place to move to", () => {
  expect(queuedActions(0, 1)).toEqual(["edit", "send", "remove"]);
  expect(queuedActions(0, 3)).toEqual(["edit", "send", "down", "remove"]);
  expect(queuedActions(1, 3)).toEqual(["edit", "send", "up", "down", "remove"]);
  expect(queuedActions(2, 3)).toEqual(["edit", "send", "up", "remove"]);
});

it("moves one message a place and names every message in the new order", () => {
  expect(moveQueued(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
  expect(moveQueued(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
  expect(moveQueued(["a", "b"], "a", -1)).toBeNull();
  expect(moveQueued(["a", "b"], "b", 1)).toBeNull();
  expect(moveQueued(["a"], "gone", 1)).toBeNull();
});

it("maps each change to its rpc", () => {
  expect(queuedCall("b", { kind: "edit", id: "q", text: "x" })).toEqual([
    "dozoQueue/editQueued",
    { id: "q", text: "x" },
  ]);
  expect(queuedCall("b", { kind: "remove", id: "q" })).toEqual([
    "dozoQueue/removeQueued",
    { id: "q" },
  ]);
  expect(queuedCall("b", { kind: "send", id: "q" })).toEqual([
    "dozoQueue/sendQueuedNow",
    { id: "q" },
  ]);
  expect(queuedCall("b", { kind: "order", ids: ["x", "y"] })).toEqual([
    "dozoQueue/reorderQueued",
    { botId: "b", ids: ["x", "y"] },
  ]);
});
