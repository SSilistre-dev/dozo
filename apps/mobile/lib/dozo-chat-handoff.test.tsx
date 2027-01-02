// @vitest-environment ctrl-dom
import "./dozo-chat-native.test-support";
import { deferred } from "@rakazo/core/test-async";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAccountSwitching } from "../components/inbox/account-switching";
import { preloadChats } from "./inbox/preload-chats";
import { currentSavedChatsScope, primeSavedChatsScope, savedChatsScope } from "./inbox/saved-chats";
import { configureUnsentSends } from "./thread/send/thread-feedback";
import { prepareUnsentSends, tryPrepareUnsentSendsSync } from "./thread/send/unsent-sends";

const state = vi.hoisted(() => ({
  apiBase: "https://one.example.test",
  selected: "first" as string | null,
  generation: 0,
  target: {
    apiBase: "https://one.example.test",
    userId: "user",
    email: "",
    headers: {},
    leftAt: 0,
  },
  rpc: vi.fn(),
  loadSessionToken: vi.fn(async () => "dummy"),
}));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  Directory: class {
    exists = false;
  },
  File: class {
    exists = false;
  },
}));
vi.mock("./i18n/i18n", () => ({ getActiveUiLocale: () => "en" }));
vi.mock("./api/api", () => ({
  selectedSpaceId: () => state.selected,
  currentApiBase: () => state.apiBase,
  currentSpaceSelectionGeneration: () => 1,
  isServerReachable: () => true,
  passwordChangeInFlight: () => false,
  captureApiRequestContext: async () => ({ apiBase: state.apiBase, headers: {} }),
  rpc: state.rpc,
}));
vi.mock("./api/session", () => ({
  currentSessionGeneration: () => state.generation,
  loadSessionToken: state.loadSessionToken,
  loadVerifiedScope: async () => ({
    apiBase: state.apiBase,
    userId: "user",
    spaceId: state.selected ?? "default-space",
    selectionId: state.selected,
  }),
}));
vi.mock("./artifacts/artifact-cache-session", () => ({
  artifactCacheSession: async () => `namespace-${state.generation}`,
}));
vi.mock("./artifacts/artifact-upload", () => ({}));
vi.mock("./personal-calendar/device-calendar-key", () => ({
  foregroundCalendarDeviceKey: () => undefined,
}));
vi.mock("./thread/send/thread-feedback", () => ({
  configureUnsentSends: vi.fn(),
  restoreUnsentSends: () => undefined,
}));
vi.mock("./thread/send/outbox-disk", () => ({ outboxDisk: {} }));

vi.mock("./api/api-server", () => ({
  switchAccount: async () => {
    state.generation++;
    return { ok: true };
  },
}));
vi.mock("./api/endpoint", () => ({}));
vi.mock("./api/server-menu", () => ({}));
vi.mock("./api/saved-servers", () => ({}));
vi.mock("./api/server-headers", () => ({ serverHeaders: () => ({}) }));
vi.mock("./api/server-sessions", () => ({
  currentSessionAccount: () => state.target,
  parkedAccounts: () => [state.target],
}));
vi.mock("./auth/auth-routing", () => ({}));
vi.mock("./spaces/organizations", () => ({ organizationSwitchEpoch: () => 1 }));
vi.mock("./thread/send/unsent-send-warning", () => ({ confirmUnsentSendLoss: async () => true }));

const outbox = vi.mocked(configureUnsentSends).mock.calls[0]![0];
const prime = (spaceId: string) =>
  primeSavedChatsScope({ apiBase: state.apiBase, userId: "user", spaceId });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await vi.dynamicImportSettled();
  state.generation++;
  state.apiBase = "https://one.example.test";
  state.selected = "first";
  state.loadSessionToken.mockClear();
  state.rpc
    .mockReset()
    .mockResolvedValue({ threadId: "t", botId: "same-bot", messages: [], cursor: 4 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["first", null])(
  "does not lend a parked chat's Space to a send after selection %s stays put",
  async (selection) => {
    state.selected = selection;
    await prime("tapped");
    if (!tryPrepareUnsentSendsSync()) await prepareUnsentSends();
    expect(outbox.scope()?.spaceId).toBe(selection ?? "default-space");
    expect(currentSavedChatsScope()?.spaceId).not.toBe("tapped");
  },
);

it("keeps synchronous sending for a matching parked account and space", async () => {
  await prime("first");
  state.loadSessionToken.mockClear();
  expect(tryPrepareUnsentSendsSync()).toBe(true);
  expect(outbox.scope()).toMatchObject({
    spaceId: "first",
    apiBase: state.apiBase,
    userId: "user",
  });
  expect(state.loadSessionToken).not.toHaveBeenCalled();
});

it.each(["server", "session"])(
  "drops a deferred inbox request when the %s changes but the Space id matches",
  async (what) => {
    await savedChatsScope();
    const pending = deferred<() => void>();
    let first = true;
    const pass = preloadChats([{ botId: "same-bot", revision: "v1" }], (run) => {
      if (!first) return run();
      first = false;
      pending.resolve(run);
    });
    const resume = await pending.promise;
    if (what === "server") state.apiBase = "https://two.example.test";
    state.generation++;
    await savedChatsScope();
    resume();
    await pass;
    expect(currentSavedChatsScope()).toMatchObject({
      apiBase: state.apiBase,
      sessionGeneration: state.generation,
      spaceId: "first",
    });
    expect(state.rpc).not.toHaveBeenCalled();
    await preloadChats([{ botId: "same-bot", revision: "v1" }], (run) => run());
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("threads/get", { botId: "same-bot" });
  },
);
async function tap(change: () => void) {
  let action!: ReturnType<typeof useAccountSwitching>;
  function View() {
    action = useAccountSwitching(state.target.apiBase, undefined);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const ready = deferred<void>(),
    resume = deferred<string>();
  const open = vi.fn();
  try {
    await act(async () => root.render(createElement(View)));
    state.loadSessionToken.mockImplementationOnce(() => {
      ready.resolve();
      return resume.promise;
    });
    await act(async () => {
      const switching = action.switchToAccount(state.target, open, undefined, {
        primeSpaceId: "first",
      });
      await ready.promise;
      change();
      resume.resolve("dummy");
      await switching;
    });
    return open;
  } finally {
    await act(async () => root.unmount());
  }
}
it("opens the requested chat when the parked account is still current", async () => {
  const open = await tap(() => {});
  expect(open).toHaveBeenCalledTimes(1);
  expect(currentSavedChatsScope()?.spaceId).toBe("first");
});
it.each(["server", "session", "space"])(
  "drops a queued parked-chat tap after a %s switch during priming",
  async (what) => {
    const open = await tap(() => {
      if (what === "space") state.selected = "second";
      else {
        state.generation++;
        if (what === "server") state.apiBase = "https://two.example.test";
      }
    });
    expect(currentSavedChatsScope()).toBeNull();
    expect(open).not.toHaveBeenCalled();
  },
);
