// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialBootstrapTarget } from "./bootstrap-target";

type SessionState = { isPending: boolean; data: unknown };
const { session, fetchAuthCapabilities, overlays } = vi.hoisted(() => {
  const listeners = new Set<(state: SessionState) => void>();
  const session = {
    state: { isPending: true, data: null } as SessionState,
    listeners,
    get: () => session.state,
    listen: vi.fn((listener: (state: SessionState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    set(state: SessionState) {
      session.state = state;
      for (const listener of [...listeners]) listener(state);
    },
  };
  return {
    session,
    fetchAuthCapabilities: vi.fn(() => Promise.resolve({})),
    overlays: {
      loaded: vi.fn((load: () => Promise<unknown>) => load()),
      reported: vi.fn(),
      language: vi.fn(() => Promise.resolve("en")),
      panelModuleLoaded: false,
      warmPanel: vi.fn(async () => ({ screen: "panel" })),
    },
  };
});
vi.mock("./auth/auth", () => ({ authClient: { $store: { atoms: { session } } } }));
vi.mock("./auth/auth-capabilities", () => ({ fetchAuthCapabilities }));
vi.mock("../pages/settings/SettingsOverlay", () => ({ screen: "settings" }));
vi.mock("../components/bot-templates/bot-templates-dialog", () => ({ screen: "new bot" }));
vi.mock("../pages/shell/chat/bot-context-menu", () => ({ screen: "bot menu" }));
vi.mock("./platform/preload-recovery", () => ({ importChunk: overlays.loaded }));
vi.mock("./dozo-lazy-surfaces", () => {
  overlays.panelModuleLoaded = true;
  return { preloadDozoSurfaces: overlays.warmPanel };
});
vi.mock("./platform/monitoring", () => ({ reportClientError: overlays.reported }));
vi.mock("./locale/i18n", () => ({ bootstrapI18n: overlays.language }));
vi.mock("../pages/dozo-auth", () => ({ screen: "sign-in" }));

import {
  appHasPainted,
  boot,
  ENGAGEMENT_WAIT_MS,
  loadCommonScreens,
  releaseBootShell,
  startAuthPageReads,
  startBootReads,
  whenEngaged,
  whenIdle,
} from "./dozo-boot";

// Capture the entry imports before any test can trigger a deliberate warm-up.
const panelAtStartup = overlays.panelModuleLoaded;

function page(rootHtml: string) {
  document.body.innerHTML = `<div id="root">${rootHtml}</div><div id="dozo-boot"><div></div></div>`;
  return document.getElementById("root")!;
}

const loader =
  '<div data-rakazo-app-state="ready"><div class="grid place-items-center"><span><svg data-slot="spinner"></svg></span></div></div>';

describe("appHasPainted", () => {
  it("waits through an empty root, pending language or session, and a whole-page spinner", () => {
    expect(appHasPainted(page(""))).toBe(false);
    expect(appHasPainted(page('<div data-rakazo-app-state="i18n-pending"></div>'))).toBe(false);
    expect(appHasPainted(page('<div data-rakazo-app-state="session-pending"></div>'))).toBe(false);
    expect(appHasPainted(page(loader))).toBe(false);
    expect(
      appHasPainted(page(loader.replace('data-slot="spinner"', 'class="dozo-loading-mark"'))),
    ).toBe(false);
  });

  it("is done once a screen, an error or a spinner inside a screen shows", () => {
    expect(appHasPainted(page('<div data-rakazo-app-state="ready"><main></main></div>'))).toBe(
      true,
    );
    expect(appHasPainted(page('<div data-rakazo-app-state="failed"></div>'))).toBe(true);
    expect(
      appHasPainted(
        page(
          '<div data-rakazo-app-state="ready"><main><svg data-slot="spinner"></svg></main></div>',
        ),
      ),
    ).toBe(true);
  });
});

describe("releaseBootShell", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps the shell while the app loads and removes it when the app paints", async () => {
    const root = page("");
    const released = vi.fn();
    releaseBootShell(document, 10_000, released);
    root.innerHTML = '<div data-rakazo-app-state="session-pending"></div>';
    await vi.advanceTimersByTimeAsync(0);
    root.innerHTML = loader;
    await vi.advanceTimersByTimeAsync(0);
    expect(document.getElementById("dozo-boot")).not.toBeNull();
    expect(released).not.toHaveBeenCalled();
    root.innerHTML = '<div data-rakazo-app-state="ready"><main></main></div>';
    await vi.advanceTimersByTimeAsync(0);
    expect(document.getElementById("dozo-boot")).toBeNull();
    expect(released).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("gives up after the limit so a stuck load is not hidden", () => {
    page("");
    const released = vi.fn();
    releaseBootShell(document, 10_000, released);
    vi.advanceTimersByTime(9_999);
    expect(document.getElementById("dozo-boot")).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(document.getElementById("dozo-boot")).toBeNull();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("releases at once when there is no shell or the app already painted", () => {
    document.body.innerHTML = '<div id="root"></div>';
    const withoutShell = vi.fn();
    releaseBootShell(document, 10_000, withoutShell);
    expect(withoutShell).toHaveBeenCalledTimes(1);

    page('<div data-rakazo-app-state="ready"><main></main></div>');
    releaseBootShell(document, 10_000);
    expect(document.getElementById("dozo-boot")).toBeNull();
  });
});

describe("startBootReads", () => {
  beforeEach(() => {
    session.listen.mockClear();
    session.listeners.clear();
    session.state = { isPending: true, data: null };
    fetchAuthCapabilities.mockClear();
  });

  it("starts the session and capability reads on a chat route", () => {
    expect(startBootReads("/app/bot_1", false)).toBe(true);
    expect(session.listen).toHaveBeenCalledTimes(1);
    expect(fetchAuthCapabilities).toHaveBeenCalledTimes(1);
  });

  it("primes other app routes without warming chat menus or requesting a fictitious bot", () => {
    const routes = [
      "/app/collections/a",
      "/app/dashboard",
      "/app/calendar",
      "/app/mail",
      "/app/c/a",
    ];
    for (const path of routes) {
      expect(initialBootstrapTarget(path, false)).toEqual({ botId: undefined, groupId: undefined });
      expect(startBootReads(path, false)).toBe(false);
    }
    expect(fetchAuthCapabilities).toHaveBeenCalledTimes(routes.length);
    expect(startBootReads("/app/g/one", false)).toBe(true);
  });

  it("stops listening to the session at its first answer", () => {
    startBootReads("/app", false);
    session.set({ isPending: true, data: null });
    expect(session.listeners.size).toBe(1);
    session.set({ isPending: false, data: null });
    expect(session.listeners.size).toBe(0);
  });

  it("leaves other pages to load as before", () => {
    expect(startBootReads("/sign-in", false)).toBe(false);
    expect(startBootReads("/", false)).toBe(false);
    expect(session.listen).not.toHaveBeenCalled();
    expect(fetchAuthCapabilities).not.toHaveBeenCalled();
  });

  it("does not leave a failed capability read unhandled", async () => {
    fetchAuthCapabilities.mockReturnValueOnce(Promise.reject(new Error("offline")));
    expect(startBootReads("/", true)).toBe(true);
    await flush();
  });
});

describe("startAuthPageReads", () => {
  beforeEach(() => {
    session.listen.mockClear();
    fetchAuthCapabilities.mockClear();
    overlays.loaded.mockClear();
  });

  it("starts the session, the sign-in options and the page's code together", () => {
    expect(startAuthPageReads("/sign-in")).toBe(true);
    expect(session.listen).toHaveBeenCalledTimes(1);
    expect(fetchAuthCapabilities).toHaveBeenCalledTimes(1);
    expect(overlays.loaded).toHaveBeenCalledTimes(1);
  });

  it("covers sign-up and the email steps and nothing else", () => {
    expect(startAuthPageReads("/sign-up/email")).toBe(true);
    expect(startAuthPageReads("/sign-in-help")).toBe(false);
    expect(startAuthPageReads("/app")).toBe(false);
  });
});

describe("whenIdle", () => {
  it("loads when the browser is idle, ignoring a chunk that fails", async () => {
    const idle: Array<() => void> = [];
    const view = {
      location,
      setTimeout: vi.fn(),
      requestIdleCallback: vi.fn((callback: () => void) => idle.push(callback)),
    };
    const failing = vi.fn(() => Promise.reject(new Error("stale chunk")));
    whenIdle(view as never, failing);
    expect(failing).not.toHaveBeenCalled();
    idle[0]!();
    await flush();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(view.setTimeout).not.toHaveBeenCalled();
  });

  it("falls back to a short timer where idle callbacks do not exist", () => {
    const timers: Array<() => void> = [];
    const view = { location, setTimeout: vi.fn((callback: () => void) => timers.push(callback)) };
    const load = vi.fn(() => Promise.resolve());
    whenIdle(view as never, load);
    expect(view.setTimeout).toHaveBeenCalledWith(expect.any(Function), 2_000);
    timers[0]!();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("whenEngaged", () => {
  function engagedView() {
    const listeners = new Map<string, () => void>();
    const timers: Array<() => void> = [];
    return {
      listeners,
      timers,
      view: {
        location,
        addEventListener: vi.fn((name: string, listener: () => void) =>
          listeners.set(name, listener),
        ),
        removeEventListener: vi.fn((name: string) => listeners.delete(name)),
        setTimeout: vi.fn((callback: () => void) => timers.push(callback)),
        clearTimeout: vi.fn(),
        requestIdleCallback: vi.fn((callback: () => void) => callback()),
      },
    };
  }

  it("loads on the first touch or key and not again", async () => {
    const { view, listeners } = engagedView();
    const load = vi.fn(() => Promise.resolve());
    whenEngaged(view as never, load);
    expect(load).not.toHaveBeenCalled();
    listeners.get("pointerdown")!();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it("loads after the wait when nobody touches the page", async () => {
    const { view } = engagedView();
    const load = vi.fn(() => Promise.resolve());
    whenEngaged(view as never, load);
    expect(view.setTimeout).toHaveBeenCalledWith(expect.any(Function), ENGAGEMENT_WAIT_MS);
    const [timer] = view.setTimeout.mock.calls[0] as unknown as [() => void];
    timer();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("boot", () => {
  it("loads the menus' and windows' stylesheet beside the app, not in the page's own", async () => {
    page("");
    vi.resetModules();
    overlays.loaded.mockClear();
    await import("./dozo-boot");
    await vi.waitFor(() => expect(overlays.loaded).toHaveBeenCalledTimes(1));
  });

  it("reports a stylesheet that could not load, once, instead of dropping it", async () => {
    page("");
    const failure = new Error("offline");
    overlays.loaded.mockImplementationOnce(() => Promise.reject(failure));
    overlays.reported.mockClear();
    vi.resetModules();
    await import("./dozo-boot");
    await vi.waitFor(() => expect(overlays.reported).toHaveBeenCalledTimes(1));
    expect(overlays.reported).toHaveBeenCalledWith(failure, "react.render", {
      stage: "dozo-overlay-styles",
    });
  });

  it("loads the common screens after a chat route paints", async () => {
    expect(panelAtStartup).toBe(false);
    await expect(loadCommonScreens()).resolves.toEqual([
      expect.objectContaining({ screen: "settings" }),
      expect.objectContaining({ screen: "new bot" }),
      expect.objectContaining({ screen: "bot menu" }),
      expect.objectContaining({ screen: "panel" }),
    ]);
    expect(overlays.panelModuleLoaded).toBe(true);
    overlays.warmPanel.mockClear();
    const idle: Array<() => void> = [];
    const chat = {
      location: { pathname: "/app" },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      clearTimeout: vi.fn(),
      setTimeout: vi.fn(),
      requestIdleCallback: vi.fn((callback: () => void) => idle.push(callback)),
    };
    session.state = { isPending: false, data: { user: { id: "u1" } } };
    const root = page("");
    boot(chat as never, document);
    expect(chat.addEventListener).not.toHaveBeenCalled();
    root.innerHTML = '<div data-rakazo-app-state="ready"><main></main></div>';
    await flush();
    expect(chat.addEventListener).toHaveBeenCalledWith("pointerdown", expect.any(Function), {
      once: true,
      passive: true,
    });
    expect(chat.requestIdleCallback).not.toHaveBeenCalled();
    const touch = chat.addEventListener.mock.calls.find(([name]) => name === "pointerdown");
    const [, engage] = touch as [string, () => void];
    engage();
    expect(idle).toHaveLength(1);
    expect(overlays.warmPanel).not.toHaveBeenCalled();
    idle[0]!();
    await vi.waitFor(() => expect(overlays.warmPanel).toHaveBeenCalledTimes(1));
  });

  it("starts the language catalog at boot and leaves the shell to the app", async () => {
    window.localStorage.setItem("rakazo.signed-in-before", "1");
    window.history.pushState({}, "", "/app");
    page("");
    vi.resetModules();
    overlays.language.mockClear();
    overlays.loaded.mockClear();
    await import("./dozo-boot");
    expect(overlays.language).toHaveBeenCalledTimes(1);
    // Only the overlay stylesheet: the shell's code runs when the app draws it.
    expect(overlays.loaded).toHaveBeenCalledTimes(1);
    window.localStorage.removeItem("rakazo.signed-in-before");
    window.history.pushState({}, "", "/");
  });

  it("preloads nothing for a signed-out visitor or a browser saving data", () => {
    const signedIn = { isPending: false, data: { user: { id: "u1" } } };
    const chat = (saveData: boolean) => ({
      location: { pathname: "/app" },
      navigator: { connection: { saveData } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      clearTimeout: vi.fn(),
      setTimeout: vi.fn(),
    });
    session.state = { isPending: false, data: null };
    const signedOut = chat(false);
    page('<div data-rakazo-app-state="ready"><main></main></div>');
    boot(signedOut as never, document);
    expect(signedOut.addEventListener).not.toHaveBeenCalled();

    session.state = signedIn;
    const saving = chat(true);
    page('<div data-rakazo-app-state="ready"><main></main></div>');
    boot(saving as never, document);
    expect(saving.addEventListener).not.toHaveBeenCalled();

    const plain = chat(false);
    page('<div data-rakazo-app-state="ready"><main></main></div>');
    boot(plain as never, document);
    expect(plain.addEventListener).toHaveBeenCalledTimes(2);
  });

  it("preloads nothing on other pages", () => {
    const other = {
      location: { pathname: "/sign-in" },
      addEventListener: vi.fn(),
      setTimeout: vi.fn(),
    };
    page('<div data-rakazo-app-state="ready"><main></main></div>');
    boot(other as never, document);
    expect(other.addEventListener).not.toHaveBeenCalled();
  });
});
