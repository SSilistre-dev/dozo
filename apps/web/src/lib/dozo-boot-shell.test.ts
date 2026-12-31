// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// public/dozo-boot.js runs as a plain script before first paint; this runs the same file.
import script from "../../public/dozo-boot.js?raw";
import { SIGNED_IN_BEFORE_KEY } from "./auth/returning-user";
import { AUTH_MODES } from "./dozo-auth-paths";
import {
  BOTS_SIDEBAR_MINI_WIDTH,
  clampBotsSidebarWidth,
  maximumBotsSidebarWidth,
  readBotsSidebarWidth,
} from "./preferences/bots-sidebar-pref";

function runAt(path: string, viewport = 1280, saved: Record<string, string> = {}) {
  window.history.replaceState(null, "", path);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: viewport });
  for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  new Function(script)();
  // Only the sidebar is under test here: the load watch has its own tests below.
  (window as { dozoBootStarted?: () => void }).dozoBootStarted?.();
  const root = document.documentElement;
  const side = root.style.getPropertyValue("--dozo-boot-side");
  return { chat: root.dataset.dozoBoot, side: side ? Number.parseInt(side, 10) : null };
}

/** The width the app's sidebar opens at for the one user this browser saved, or for a new one. */
function appWidth(viewport: number, userId: string | null) {
  return clampBotsSidebarWidth(readBotsSidebarWidth(userId), maximumBotsSidebarWidth(viewport));
}

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.dozoBoot;
  document.documentElement.style.removeProperty("--dozo-boot-side");
  delete (window as { rakazoDesktop?: unknown }).rakazoDesktop;
});

describe("app preload", () => {
  const preloads = () =>
    [...document.head.querySelectorAll('link[rel="modulepreload"]')].map((l) =>
      l.getAttribute("href"),
    );
  beforeEach(() => {
    document.head.innerHTML =
      '<meta name="dozo-app-preload" content="/assets/app.js"><meta name="dozo-shell-preload" content="/assets/a.js /assets/b.js">';
  });
  afterEach(() => {
    document.head.innerHTML = "";
  });

  it("asks for the shell's files on a chat route of someone who signed in here before", () => {
    runAt("/app/bot_1", 1280, { [SIGNED_IN_BEFORE_KEY]: "1" });
    expect(preloads()).toEqual(["/assets/app.js", "/assets/a.js", "/assets/b.js"]);
  });

  it.each([
    "/app/artifacts/a",
    "/app/board",
    "/app/c/ask",
    "/app/calendar",
    "/app/collections/items",
    "/app/dashboard",
    "/app/mail",
    "/app/x/link",
  ])("leaves the chat shell off %s for returning visitors", (path) => {
    expect(runAt(path, 1280, { [SIGNED_IN_BEFORE_KEY]: "1" }).chat).toBeUndefined();
    expect(preloads()).toEqual(["/assets/app.js"]);
  });

  it("asks for the app's file on every page but the sign-in ones, and for the shell's on no other", () => {
    runAt("/app");
    expect(preloads()).toEqual(["/assets/app.js"]);
    for (const link of document.head.querySelectorAll("link")) link.remove();
    runAt("/verify-email");
    expect(preloads()).toEqual(["/assets/app.js"]);
  });

  it.each(Object.keys(AUTH_MODES))("asks for nothing at %s", (path) => {
    runAt(path, 1280, { [SIGNED_IN_BEFORE_KEY]: "1" });
    expect(preloads()).toEqual([]);
  });

  const signInHints =
    '<meta name="dozo-signin-preload" content="/base/main.css /base/auth.css /base/auth.js">';

  it.each(["/sign-in", "/sign-in/?next=%2Fapp%2Fbot&lang=tr"])(
    "warms the form at %s without applying styles, loading the app or changing the destination",
    (path) => {
      document.head.insertAdjacentHTML(
        "afterbegin",
        '<meta name="dozo-entry-preload" content="/base/main.js">' + signInHints,
      );
      const state = runAt(path, 390, { [SIGNED_IN_BEFORE_KEY]: "1" });
      expect(state.chat).toBeUndefined();
      expect(location.pathname + location.search).toBe(path);
      expect(preloads()).toEqual(["/base/main.js", "/base/auth.js"]);
      const styles = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"]')];
      expect(styles.map((link) => [link.getAttribute("href"), link.as, link.crossOrigin])).toEqual([
        ["/base/main.css", "style", ""],
        ["/base/auth.css", "style", ""],
      ]);
      expect(document.head.querySelector("script, link[rel=stylesheet]")).toBeNull();
    },
  );

  it.each<[string, string[]]>([
    ["/sign-up", []],
    ["/sign-in/email", []],
    ["/forgot-password", []],
    ["/verify-email", ["/assets/app.js"]],
    ["/sign-in-help", ["/assets/app.js"]],
    ["/app/bot", ["/assets/app.js", "/assets/a.js", "/assets/b.js"]],
  ])("does not warm the sign-in form on %s", (path, expected) => {
    document.head.insertAdjacentHTML("afterbegin", signInHints);
    runAt(path, 390, { [SIGNED_IN_BEFORE_KEY]: "1" });
    expect(preloads()).toEqual(expected);
    expect(document.head.querySelector("link[rel=preload]")).toBeNull();
  });

  it("leaves the original sign-in load order alone under Save-Data", () => {
    document.head.insertAdjacentHTML("afterbegin", signInHints);
    window.history.replaceState(null, "", "/sign-in");
    new Function("navigator", script)({ connection: { saveData: true } });
    (window as { dozoBootStarted?: () => void }).dozoBootStarted?.();
    expect(document.head.querySelector("link")).toBeNull();
  });

  it("asks for the startup code's files first, on every page", () => {
    document.head.insertAdjacentHTML(
      "afterbegin",
      '<meta name="dozo-entry-preload" content="/assets/react.js /assets/main.js">',
    );
    runAt("/sign-in");
    expect(preloads()).toEqual(["/assets/react.js", "/assets/main.js"]);
    for (const link of document.head.querySelectorAll("link")) link.remove();
    runAt("/app");
    expect(preloads()).toEqual(["/assets/react.js", "/assets/main.js", "/assets/app.js"]);
  });

  it("asks for the app's file at an address that only looks like an auth one", () => {
    runAt("/sign-in/other");
    expect(preloads()).toEqual(["/assets/app.js"]);
  });
});

describe("boot shell script", () => {
  it("draws no sidebar outside the chat routes", () => {
    expect(runAt("/sign-in")).toEqual({ chat: undefined, side: null });
    expect(runAt("/")).toEqual({ chat: undefined, side: null });
  });

  it("draws on a chat route, and on the desktop app's start page", () => {
    expect(runAt("/app").chat).toBe("chat");
    (window as { rakazoDesktop?: unknown }).rakazoDesktop = {};
    expect(runAt("/").chat).toBe("chat");
  });

  it.each([1920, 1280, 900, 700, 560])(
    "matches the app's sidebar width with nothing saved, at a %ipx viewport",
    (viewport) => {
      expect(runAt("/app", viewport).side).toBe(appWidth(viewport, null));
    },
  );

  it.each([
    ["300", 1280],
    ["900", 1280],
    ["12", 1280],
    ["450", 700],
    ["not a number", 1280],
  ])("matches the app's width for a saved %s at a %ipx viewport", (width, viewport) => {
    const saved = { "rakazo:bots-sidebar-width:u1": width };
    expect(runAt("/app/bot_1", viewport, saved).side).toBe(appWidth(viewport, "u1"));
  });

  it("draws the narrow sidebar when it was collapsed", () => {
    const saved = {
      "rakazo:bots-sidebar-width:u1": "300",
      "rakazo:bots-sidebar-collapsed:u1": "1",
    };
    expect(runAt("/app", 1280, saved).side).toBe(BOTS_SIDEBAR_MINI_WIDTH);
  });

  it("uses the new user's width when several people used this browser", () => {
    const saved = {
      "rakazo:bots-sidebar-width:u1": "300",
      "rakazo:bots-sidebar-width:u2": "400",
    };
    expect(runAt("/app", 1280, saved).side).toBe(appWidth(1280, null));
  });
});

describe("boot shell watch", () => {
  const reload = vi.fn();
  type Watched = Window & { dozoBootStarted?: () => void };

  function start(online = true) {
    // A page has one watch: the one of the page before stops.
    (window as Watched).dozoBootStarted?.();
    document.body.innerHTML =
      '<div id="root"></div><div id="dozo-boot" aria-hidden="true"><div></div></div>';
    const nav = { language: "tr-TR", onLine: online };
    const { origin } = window.location;
    new Function("location", "navigator", script)({ pathname: "/app", origin, reload }, nav);
  }
  /** The entry script failed to load, as the browser reports it. */
  function entryFails(src = "/assets/index.js") {
    const entry = document.createElement("script");
    entry.type = "module";
    entry.src = src;
    document.head.append(entry);
    entry.dispatchEvent(new Event("error"));
    entry.remove();
  }
  const shell = () => document.getElementById("dozo-boot")!;

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    (window as Watched).dozoBootStarted?.();
    delete (window as Watched).dozoBootStarted;
    vi.useRealTimers();
    reload.mockReset();
    sessionStorage.clear();
  });

  it("reloads once when the app's code fails to load, then offers a retry", () => {
    start();
    entryFails();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(shell().dataset.state).toBeUndefined();
    // The reloaded page fails again within 30 seconds: no loop, the shell says so.
    start();
    entryFails();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(shell().dataset.state).toBe("unreachable");
    expect(shell().getAttribute("aria-hidden")).toBeNull();
    expect(shell().textContent).toContain("Sunucuya ulaşılamıyor.");
    shell().querySelector("button")!.click();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("ignores another site's script the page's policy blocks, such as an injected beacon", () => {
    start();
    entryFails("https://analytics.example/beacon.js");
    start();
    entryFails("https://analytics.example/beacon.js");
    expect(reload).not.toHaveBeenCalled();
    expect(shell().dataset.state).toBeUndefined();
  });

  it("offers a retry without reloading while the browser is offline", () => {
    start(false);
    entryFails();
    expect(reload).not.toHaveBeenCalled();
    expect(shell().dataset.state).toBe("unreachable");
  });

  it("brings the shell back with its retry when the app finds no catalog after it ran", () => {
    start();
    (window as Watched).dozoBootStarted?.();
    shell().remove();
    (window as Watched & { dozoBootUnreachable?: () => void }).dozoBootUnreachable?.();
    expect(shell().dataset.state).toBe("unreachable");
    expect(shell().textContent).toContain("Şimdi tekrar dene");
  });

  it("offers a retry when the app's code hangs, and stays quiet once it runs", () => {
    start();
    vi.advanceTimersByTime(14_999);
    expect(shell().dataset.state).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(shell().dataset.state).toBe("unreachable");

    start();
    (window as Watched).dozoBootStarted?.();
    vi.advanceTimersByTime(60_000);
    entryFails();
    expect(shell().dataset.state).toBeUndefined();
    expect(reload).not.toHaveBeenCalled();
  });
});
