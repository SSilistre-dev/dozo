import { bestEffort } from "@rakazo/logging/best-effort";
import { authClient } from "./auth/auth";
import { fetchAuthCapabilities } from "./auth/auth-capabilities";
import { hasSignedInBefore } from "./auth/returning-user";
import { initialBootstrapTarget } from "./bootstrap-target";
import { preloadDozoSurfaces } from "./dozo-lazy-surfaces";
import { bootstrapI18n } from "./locale/i18n";
import { reportClientError } from "./platform/monitoring";
import { importChunk } from "./platform/preload-recovery";

/** The shell `index.html` draws before any script runs; see `dozo-boot.js` in `public/`. */
const BOOT_SHELL_ID = "dozo-boot";

/**
 * Whether the app has drawn something of its own: a screen, a sign-in form or an error. Until
 * then (empty root, language or session still loading, a whole-page spinner) the shell stays.
 */
export function appHasPainted(root: ParentNode): boolean {
  if (!root.querySelector("*")) return false;
  if (root.querySelector('[data-rakazo-app-state$="-pending"]')) return false;
  // The whole-page wait shows the dragon's head in place of upstream's spinner (PageLoading).
  return !root.querySelector(
    '[data-rakazo-app-state="ready"] > .place-items-center :is([data-slot="spinner"], .dozo-loading-mark)',
  );
}

/**
 * Removes the boot shell in the same frame as the app's first real paint, then calls `released`.
 * A load that never settles must not stay hidden behind it, so it goes after `giveUpMs` anyway.
 */
export function releaseBootShell(
  doc: Document,
  giveUpMs: number,
  released: () => void = () => {},
): void {
  const shell = doc.getElementById(BOOT_SHELL_ID);
  const root = doc.getElementById("root");
  let done = false;
  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    if (done) return;
    done = true;
    observer?.disconnect();
    clearTimeout(timer);
    shell?.remove();
    released();
  };
  if (!shell || !root || appHasPainted(root)) {
    release();
    return;
  }
  observer = new MutationObserver(() => {
    if (appHasPainted(root)) release();
  });
  observer.observe(root, { childList: true, subtree: true });
  timer = setTimeout(release, giveUpMs);
}

/**
 * On a chat route the bootstrap request already starts while modules load. The session and the
 * deployment capabilities do not depend on it, so they start with it instead of after the
 * language catalog and the session.
 */
export function startBootReads(pathname: string, desktop: boolean): boolean {
  if (!initialBootstrapTarget(pathname, desktop)) return false;
  readSessionAndCapabilities();
  return true;
}

/** The sign-in and sign-up addresses, with the email step of each. */
const AUTH_PAGE_PATH = /^\/sign-(in|up)(\/email)?\/?$/;

/**
 * A sign-in or sign-up page needs the session answer, the sign-in options and the page's own code,
 * and none depends on another: they start together at boot instead of one after the other.
 */
export function startAuthPageReads(pathname: string): boolean {
  if (!AUTH_PAGE_PATH.test(pathname)) return false;
  readSessionAndCapabilities();
  void bestEffort(
    "load the sign-in page at boot",
    importChunk(() => import("../pages/dozo-auth")),
  );
  return true;
}

function readSessionAndCapabilities(): void {
  // Listening mounts the session store, which reads the session once; the app subscribes before
  // the answer comes and shares that read. The listener goes with the first answer.
  const session = authClient.$store.atoms.session;
  const stop = session?.listen((state: { isPending: boolean }) => {
    if (!state.isPending) stop?.();
  });
  // Failure clears the cached request, so the subscription gate asks again.
  void bestEffort("read the sign-in options at boot", fetchAuthCapabilities());
}

type BootWindow = Pick<
  Window,
  "addEventListener" | "clearTimeout" | "location" | "removeEventListener" | "setTimeout"
> & {
  navigator?: Partial<Navigator> & { connection?: { saveData?: boolean } };
  /** Set by `public/dozo-boot.js`: stops its watch for an app whose code never runs. */
  dozoBootStarted?: () => void;
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  rakazoDesktop?: unknown;
};

/**
 * Runs `load` once the browser is idle (or after a short wait where it cannot say), ignoring a
 * failure: the screen loads again when it opens.
 */
export function whenIdle(view: BootWindow, load: () => Promise<unknown>): void {
  const run = () => void bestEffort("load a screen while idle", load());
  if (view.requestIdleCallback) view.requestIdleCallback(run, { timeout: 5_000 });
  else view.setTimeout(run, 2_000);
}

/** Without a first touch, key or click, the common screens still load after this long. */
export const ENGAGEMENT_WAIT_MS = 20_000;

/**
 * Runs `load` when someone first touches, clicks or types, or after `ENGAGEMENT_WAIT_MS` when they
 * do not, so the first seconds of a page spend the main thread on what is on screen. The screens
 * these load are only wanted once a hand is on the page.
 */
export function whenEngaged(view: BootWindow, load: () => Promise<unknown>): void {
  const events = ["pointerdown", "keydown"] as const;
  let timer: number | undefined;
  const start = () => {
    for (const name of events) view.removeEventListener(name, start);
    view.clearTimeout(timer);
    whenIdle(view, load);
  };
  for (const name of events) view.addEventListener(name, start, { once: true, passive: true });
  timer = view.setTimeout(start, ENGAGEMENT_WAIT_MS);
}

/** The screens people open most: settings (with billing and models), a new bot, a bot's menu. */
export const loadCommonScreens = () =>
  Promise.all([
    import("../pages/settings/SettingsOverlay"),
    import("../components/bot-templates/bot-templates-dialog"),
    import("../pages/shell/chat/bot-context-menu"),
    preloadDozoSurfaces(),
  ]);

/** Whether someone is signed in, by the session store's last answer. */
function signedIn(): boolean {
  return Boolean(authClient.$store.atoms.session?.get()?.data);
}

/**
 * Once the app has painted a chat route for a signed-in user, its common screens load while the
 * browser is idle, unless the browser asks to save data.
 */
export function boot(view: BootWindow, doc: Document): void {
  view.dozoBootStarted?.();
  // Menus, dialogs and the settings windows are not on screen at the first paint, so their
  // stylesheet loads beside the app instead of in front of it. A failure is reported, not retried:
  // the browser keeps a failed import for the page's lifetime and Vite keeps the failed link, so a
  // second try could not succeed. A stale deploy's missing file reloads the page, as for any
  // chunk (`importChunk`); on a bad network the menus stay plain until the next load.
  void importChunk(() => import("@rakazo/ui-web/dozo-overlays.css")).catch((error: unknown) =>
    reportClientError(error, "react.render", { stage: "dozo-overlay-styles" }),
  );
  // The language catalog and, for someone who has signed in here before, the shell start loading
  // beside the app's own code instead of after its first render and the session answer.
  void bestEffort("load the language catalog at boot", bootstrapI18n());
  const chatRoute = startBootReads(view.location.pathname, Boolean(view.rakazoDesktop));
  startAuthPageReads(view.location.pathname);
  if (chatRoute && hasSignedInBefore()) {
    void bestEffort(
      "load the app shell at boot",
      importChunk(() => import("../pages/dozo-signed-in")),
    );
  }
  releaseBootShell(doc, 10_000, () => {
    if (!chatRoute || view.navigator?.connection?.saveData || !signedIn()) return;
    whenEngaged(view, loadCommonScreens);
  });
}

boot(window, document);
