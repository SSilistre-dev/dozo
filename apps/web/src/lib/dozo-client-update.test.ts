// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

const parts = vi.hoisted(() => ({
  idle: [] as Array<() => Promise<unknown>>,
  engaged: [] as Array<() => Promise<unknown>>,
  stop: vi.fn(),
  watcher: { install: vi.fn(), navigated: vi.fn() },
  loadVoice: vi.fn(),
}));
vi.mock("./dozo-boot", () => ({
  whenIdle: (_window: unknown, load: () => Promise<unknown>) => parts.idle.push(load),
  whenEngaged: (_window: unknown, load: () => Promise<unknown>) => parts.engaged.push(load),
}));
vi.mock("./platform/client-update", () => ({ clientUpdates: () => parts.watcher }));
vi.mock("./calls/call-activity", () => {
  parts.loadVoice();
  return { voiceWorkInProgress: () => true };
});

/** The module remembers the watcher once it has loaded it, so each case starts from a fresh one. */
const fresh = async () => {
  vi.resetModules();
  return (await import("./dozo-client-update")).clientUpdates;
};

afterEach(() => {
  parts.idle.length = 0;
  parts.engaged.length = 0;
  window.history.replaceState(null, "", "/");
  vi.clearAllMocks();
});

it("starts the watcher once the browser is idle, and not before", async () => {
  parts.watcher.install.mockReturnValue(parts.stop);
  const stop = (await fresh())().install();
  expect(parts.watcher.install).not.toHaveBeenCalled();
  await parts.idle[0]?.();
  expect(parts.watcher.install).toHaveBeenCalledTimes(1);
  stop();
  expect(parts.stop).toHaveBeenCalledTimes(1);
});

it("does not start the watcher that was stopped before the browser was idle", async () => {
  (await fresh())().install()();
  await parts.idle[0]?.();
  expect(parts.watcher.install).not.toHaveBeenCalled();
});

it("passes a navigation on once the watcher is loaded", async () => {
  parts.watcher.install.mockReturnValue(parts.stop);
  const updates = (await fresh())();
  updates.navigated();
  expect(parts.watcher.navigated).not.toHaveBeenCalled();
  updates.install();
  await parts.idle[0]?.();
  updates.navigated();
  expect(parts.watcher.navigated).toHaveBeenCalledTimes(1);
});

it("keeps active calls protected before idle without loading the voice stack for updates", async () => {
  const updates = await fresh();
  const { setActiveCall, voiceWorkInProgress } = await import("./calls/call-runtime-hooks");
  setActiveCall(true);
  updates().install();
  expect(voiceWorkInProgress()).toBe(true);
  await parts.idle[0]?.();
  expect(voiceWorkInProgress()).toBe(true);
  expect(parts.loadVoice).not.toHaveBeenCalled();
  setActiveCall(false);
  expect(voiceWorkInProgress()).toBe(false);
});

it("waits for a first touch or key on an auth page instead of the first idle moment", async () => {
  window.history.replaceState(null, "", "/sign-in");
  parts.watcher.install.mockReturnValue(parts.stop);
  (await fresh())().install();
  expect(parts.idle).toHaveLength(0);
  await parts.engaged[0]?.();
  expect(parts.watcher.install).toHaveBeenCalledTimes(1);
});
