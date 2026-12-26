// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Stop for a running reply on the phone, as the web composer offers it (dozo-queued.tsx shows it).

type Save = {
  save: (input: unknown, send: typeof api.send) => Promise<unknown>;
  onFailed?: (error: Error, input: unknown) => unknown;
};

const api = vi.hoisted(() => ({
  send: vi.fn(async (_path: string, _input: unknown): Promise<unknown> => ({ ok: true })),
}));

vi.mock("./query/query", () => ({
  useSave: (options: Save) => ({
    run: (input: unknown) =>
      options.save(input, api.send).catch((error: Error) => options.onFailed?.(error, input)),
  }),
}));

import type { DozoChatRef } from "./dozo-chat-target";
import { useDozoStop } from "./dozo-stop-run";

type Run = { id: string; status: string };
type Snap = { run: Run | null; activeRuns?: Run[] } | null;

let root: Root;
let seen: ReturnType<typeof useDozoStop>;
const failed = vi.fn();
function Probe({ chat, snap }: { chat: DozoChatRef; snap: Snap }) {
  seen = useDozoStop(chat, snap, failed);
  return null;
}
const show = (snap: Snap, chat: DozoChatRef = { botId: "bot-1" }) =>
  act(() => root.render(<Probe chat={chat} snap={snap} />));
const stop = () => act(async () => seen!.stop());
const running = (id = "r1"): Snap => ({ run: { id, status: "running" } });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("is offered only while a reply is working or waiting on the user", () => {
  show(null);
  expect(seen).toBeNull();
  show({ run: { id: "r1", status: "completed" } });
  expect(seen).toBeNull();
  show(running());
  expect(seen).toMatchObject({ stopping: false });
  show({ run: null, activeRuns: [{ id: "r2", status: "waiting_input" }] });
  expect(seen).toMatchObject({ stopping: false });
});

it.each([
  ["a bot's chat", { botId: "bot-1" }, { botId: "bot-1" }],
  ["a side chat", { botId: "bot-1", sideThreadId: "s" }, { botId: "bot-1", sideThreadId: "s" }],
  ["an extra chat", { botId: "bot-1", chatId: "c" }, { chatBotId: "bot-1", chatId: "c" }],
  ["a group", { groupId: "g" }, { groupId: "g" }],
])("stops the reply in %s, the chat on screen", async (_, chat, target) => {
  show(running(), chat);
  await stop();
  expect(api.send.mock.calls).toEqual([["threads/stop", target]]);
});

it("stays stopping until those replies end, and a newer reply can be stopped", async () => {
  show(running());
  await stop();
  expect(seen!.stopping).toBe(true);
  await stop();
  expect(api.send).toHaveBeenCalledTimes(1);
  show(running("r2"));
  expect(seen!.stopping).toBe(false);
  await stop();
  expect(api.send).toHaveBeenCalledTimes(2);
});

it("hands a refused stop to the screen and offers Stop again", async () => {
  const refused = new Error("Only the Space owner can stop this reply");
  api.send.mockRejectedValueOnce(refused);
  show(running());
  await stop();
  expect(failed).toHaveBeenCalledWith(refused);
  expect(seen!.stopping).toBe(false);
});
