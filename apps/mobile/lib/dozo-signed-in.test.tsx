// @vitest-environment jsdom
import { deferred, flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Snapshot = { ok: true; value: string } | { ok: false };

const session = vi.hoisted(() => ({
  generation: 1,
  listeners: new Set<() => void>(),
  snapshot: vi.fn<() => Promise<Snapshot>>(),
}));

vi.mock("./api/session", () => ({
  currentReadySessionGeneration: () => session.generation,
  subscribeSessionGeneration: (listener: () => void) => {
    session.listeners.add(listener);
    return () => {
      session.listeners.delete(listener);
    };
  },
  snapshotSessionToken: session.snapshot,
}));

import { useSignedIn } from "./dozo-signed-in";

let root: Root;
let seen: (boolean | undefined)[];

function Probe() {
  seen.push(useSignedIn());
  return null;
}

async function show() {
  await act(async () => root.render(<Probe />));
  await act(() => flush());
}

async function sessionChanges() {
  await act(async () => {
    session.generation += 1;
    for (const listener of [...session.listeners]) listener();
  });
  await act(() => flush());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  session.generation = 1;
  session.listeners.clear();
  session.snapshot.mockReset();
  seen = [];
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
});

it("is undefined until the session is read, then whether a token is there", async () => {
  const read = deferred<Snapshot>();
  session.snapshot.mockReturnValueOnce(read.promise);
  await show();
  expect(seen.at(-1)).toBeUndefined();
  await act(async () => read.resolve({ ok: true, value: "token" }));
  expect(seen.at(-1)).toBe(true);
});

it("is false with no token", async () => {
  session.snapshot.mockResolvedValue({ ok: true, value: "" });
  await show();
  expect(seen.at(-1)).toBe(false);
});

it("says nothing when the keychain read fails", async () => {
  session.snapshot.mockResolvedValue({ ok: false });
  await show();
  expect(seen.at(-1)).toBeUndefined();
});

it("reads again when the session changes and drops the older answer", async () => {
  const older = deferred<Snapshot>();
  session.snapshot
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce({ ok: true, value: "" });
  await show();
  await sessionChanges();
  expect(session.snapshot).toHaveBeenCalledTimes(2);
  expect(seen.at(-1)).toBe(false);
  await act(async () => older.resolve({ ok: true, value: "token" }));
  expect(seen.at(-1)).toBe(false);
});
