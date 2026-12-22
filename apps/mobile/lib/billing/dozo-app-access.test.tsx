// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { deferred } from "@rakazo/core/test-async";
import { notifyManager } from "@tanstack/react-query";
import { act, useEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../query/query";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  snapshot: vi.fn<() => Promise<{ ok: true; value: string } | { ok: false }>>(),
  generation: 1,
  ready: 1,
  listeners: new Set<() => void>(),
  spaceListeners: new Set<() => void>(),
  space: "space-1",
  store: false,
}));
const session = (value: string) => ({ ok: true as const, value });

vi.mock("../dozo-store-build", () => ({
  get storeBuild() {
    return mocks.store;
  },
}));
vi.mock("./referral", () => ({ rememberReferral: vi.fn(), forgetReferrals: vi.fn() }));
vi.mock("expo-router", () => ({
  router: { replace: mocks.replace, dismissTo: vi.fn() },
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  useFocusEffect: (callback: () => undefined | (() => void)) => {
    useEffect(() => callback(), [callback]);
  },
}));
vi.mock("../api/api", () => ({
  rpc: mocks.rpc,
  isServerReachable: () => true,
  subscribeServerReachable: () => () => {},
  subscribeSpaceSelection: (listener: () => void) => {
    mocks.spaceListeners.add(listener);
    return () => mocks.spaceListeners.delete(listener);
  },
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => mocks.space,
  captureApiRequestContext: async () => ({
    apiBase: "https://app.example.test",
    sessionGeneration: mocks.generation,
    headers: {},
  }),
}));
vi.mock("../api/session", () => ({
  currentSessionGeneration: () => mocks.generation,
  currentReadySessionGeneration: () => mocks.ready,
  subscribeSessionGeneration: (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
  settledSessionSnapshot: mocks.snapshot,
}));
vi.mock("../auth/returning-user", () => ({ hasSignedInBefore: async () => true }));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/loading-indicator", () => ({
  LoadingIndicator: () => <i>loading</i>,
}));
vi.mock("../../components/ui/load-failure", () => ({
  LoadFailure: ({ onRetry }: { onRetry: () => void }) => (
    <button type="button" onClick={onRetry}>
      retry
    </button>
  ),
}));

import { AccessGate, AppAccess, useAppAccess } from "./dozo-app-access";

notifyManager.setScheduler((callback) => callback());
i18n.loadAndActivate({ locale: "en", messages: {} });

function App({ route = "thread" }: { route?: string }) {
  const access = useAppAccess();
  return (
    <AppAccess.Provider value={access}>
      <AccessGate route={route}>chats</AccessGate>
    </AppAccess.Provider>
  );
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  Object.assign(mocks, { generation: 1, ready: 1, space: "space-1", store: false });
  mocks.snapshot.mockResolvedValue(session("token"));
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const open = (route?: string) => act(async () => root.render(<App route={route} />));
/** Answers `me` and the billing status; an error stands for a request that fails. */
function server(me: object | Error, status?: object | Error) {
  mocks.rpc.mockImplementation(async (method: string) => {
    const answer = method === "me" ? me : status;
    if (answer instanceof Error || !answer) throw answer ?? new Error(`Unexpected ${method}`);
    return answer;
  });
}
const billing = { billingEnabled: true };
const free = { access: true, funding: "byok", state: "none", canManage: true };
const offline = new Error("offline");
const announce = (listeners: Set<() => void>) => {
  for (const listener of [...listeners]) listener();
};

describe("who opens the chats on the phone", () => {
  it.each([
    ["on Free", free],
    ["whose trial ended", { ...free, state: "canceled" }],
    ["on a paid plan", { ...free, state: "active", byokTier: "pro" }],
    ["invited to someone else's organization", { ...free, canManage: false }],
  ])("opens them for someone %s", async (_who, status) => {
    server(billing, status);
    await open();
    expect(container.textContent).toBe("chats");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("opens them on a server without billing, and in the store build, with no billing request", async () => {
    server({ billingEnabled: false });
    await open();
    expect(container.textContent).toBe("chats");
    await act(async () => root.render(null));
    queryClient.clear();
    mocks.store = true;
    server(billing);
    await open();
    expect(container.textContent).toBe("chats");
    expect(mocks.rpc.mock.calls.map(([method]) => method)).not.toContain("billing/status");
  });

  it.each([
    ["the billing request", billing],
    ["every request, as offline", offline],
  ])("opens them while %s is unanswered and after it fails", async (_what, me) => {
    const answer = deferred<never>();
    mocks.rpc.mockImplementation(async (method: string) =>
      method === "me" && me !== offline ? me : answer.promise,
    );
    await open();
    expect(container.textContent).toBe("chats");
    await act(async () => answer.reject(offline));
    expect(container.textContent).toBe("chats");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("closes them, for the plan choice, once the server answers that access is refused", async () => {
    server(billing, { ...free, access: false, funding: null });
    await open();
    expect(container.textContent).not.toContain("chats");
    expect(mocks.push).toHaveBeenCalledWith("/paywall");
  });

  it("keeps the open screen while another Space's plan is read", async () => {
    server(billing, free);
    await open();
    const answer = deferred<never>();
    mocks.rpc.mockReturnValue(answer.promise);
    await act(async () => {
      mocks.space = "space-2";
      announce(mocks.spaceListeners);
    });
    expect(container.textContent).toBe("chats");
  });
});

describe("the gate while signed out", () => {
  it("sends the chats to sign-in and leaves pairing a computer open", async () => {
    mocks.snapshot.mockResolvedValue(session(""));
    await open("dozo-pair");
    expect(container.textContent).toBe("chats");
    expect(mocks.replace).not.toHaveBeenCalled();
    await open("index");
    expect(container.textContent).not.toContain("chats");
    expect(mocks.replace).toHaveBeenCalledWith({ pathname: "/sign-in", params: { mode: "in" } });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("opens the chats after a sign-in whose token was still being saved when it was first read", async () => {
    mocks.snapshot.mockResolvedValue(session(""));
    server(billing, free);
    await open("sign-in");
    await act(async () => {
      mocks.generation = 2;
      announce(mocks.listeners);
    });
    mocks.snapshot.mockResolvedValue(session("token"));
    await act(async () => {
      mocks.ready = 2;
      announce(mocks.listeners);
    });
    await open("index");
    expect(container.textContent).toBe("chats");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("offers a retry when the saved session cannot be read", async () => {
    mocks.snapshot.mockResolvedValue({ ok: false });
    server(billing, free);
    await open();
    expect(container.textContent).toBe("retry");
    mocks.snapshot.mockResolvedValue(session("token"));
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toBe("chats");
  });
});
