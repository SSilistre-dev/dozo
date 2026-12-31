import { bestEffort } from "@rakazo/logging/best-effort";
import type { ComponentType } from "react";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PageLoading } from "./components/PageLoading";
import { nextTask, startInStages } from "./dozo-entry-stages";
import { authClient } from "./lib/auth/auth";
import { holdAnonymousGate, sessionGate } from "./lib/auth/session-gate";
import type { AuthPath } from "./lib/dozo-auth-paths";
import { AUTH_MODES, authPath } from "./lib/dozo-auth-paths";
import { noCatalog } from "./lib/dozo-boot-deadline";
import { identifyMonitoringUser } from "./lib/platform/monitoring";
import { markAfterPaint, markOnce } from "./lib/platform/performance";
import { importChunk } from "./lib/platform/preload-recovery";
import { setQueryUser } from "./lib/query/query";

/**
 * What a chunk that does not arrive in time becomes. The entry has already started, so the boot
 * shell's own stall watch is off: nothing else would leave the empty page, and a held chunk is
 * held for the whole app too, so the app is not tried again. The shell says the server cannot be
 * reached and offers a retry, as for a missing language catalog.
 */
function Unreachable() {
  useEffect(() => {
    void noCatalog();
  }, []);
  return null;
}

function lazyOrUnreachable<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  return lazy(() =>
    importChunk(load).then(
      (component) => ({ default: component }),
      () => ({ default: Unreachable }),
    ),
  );
}

/** The whole app (`App.tsx` with the signed-in avatar activity): a chunk of its own. */
let fullApp: Promise<typeof import("./dozo-full-app")> | undefined;
/** Its heaviest parts first, each in a task of its own (dozo-entry-stages.ts). */
const loadFullApp = () =>
  (fullApp ??= startInStages([
    () => import("./dozo-app-stage-contracts"),
    () => import("./dozo-app-stage-markdown"),
  ])
    .then(nextTask)
    .then(() => import("./dozo-full-app")));
const FullApp = lazyOrUnreachable(() => loadFullApp().then((module) => module.default));
// Every other page needs it at once: it loads beside the language catalog, not after it. Its code
// runs in a task after this one, which evaluates the startup code (dozo-entry-stages.ts).
if (!authPath(window.location.pathname)) {
  void bestEffort(
    "load the app at startup",
    nextTask().then(() => importChunk(loadFullApp)),
  );
}
const AuthPage = lazyOrUnreachable(() =>
  import("./pages/dozo-auth").then((module) => module.AuthPage),
);

function AnonymousAuth({ path }: { path: AuthPath }) {
  const mode = AUTH_MODES[path];
  return <AuthPage key={mode === "forgot" ? mode : path} mode={mode} />;
}

/**
 * A signed-out visitor at an auth address sees the page without the rest of the app: the sidebar,
 * the chat code and every signed-in dependency stay out of the first load. Anything else, the
 * answer that someone is signed in, a session that cannot be read, a page that fails, starts the
 * whole app, which handles it as it always did.
 */
function LeanAuth({ path }: { path: AuthPath }) {
  const session = authClient.useSession();
  const gate = sessionGate(session);
  const [holdingAnonymous, setHoldingAnonymous] = useState(false);
  const nextHolding = holdAnonymousGate(gate, holdingAnonymous);
  if (nextHolding !== holdingAnonymous) setHoldingAnonymous(nextHolding);
  useEffect(() => {
    if (gate === "anonymous") void identifyMonitoringUser(false);
  }, [gate]);
  useLayoutEffect(() => {
    // SessionApp is not mounted on a signed-out auth page. Drop the previous user's disk cache.
    if (gate === "anonymous") setQueryUser(null);
  }, [gate]);
  useLayoutEffect(() => {
    if (session.isPending) return;
    markOnce("rk:renderer:session-committed");
    markAfterPaint("rk:renderer:session-painted");
  }, [session.isPending]);
  if (gate === "authenticated" || gate === "unreachable") return <FullApp />;
  if (gate === "loading" && !nextHolding) {
    return <PageLoading data-rakazo-app-state="session-pending" />;
  }
  return (
    <div className="h-full" data-rakazo-app-state="ready">
      <AnonymousAuth path={path} />
    </div>
  );
}

export function App() {
  const path = authPath(useLocation().pathname);
  return (
    <Suspense fallback={<PageLoading data-rakazo-app-state="app-pending" />}>
      {path ? (
        <ErrorBoundary fallback={<FullApp />}>
          <LeanAuth path={path} />
        </ErrorBoundary>
      ) : (
        <FullApp />
      )}
    </Suspense>
  );
}
