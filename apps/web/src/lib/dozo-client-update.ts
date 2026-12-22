import { authPath } from "./dozo-auth-paths";
import { whenEngaged, whenIdle } from "./dozo-boot";

type Updates = ReturnType<typeof import("./platform/client-update").clientUpdates>;
let loaded: Updates | undefined;
let voiceWork: (() => boolean) | undefined;

/**
 * Whether a call, a meeting or dictation is running, for the chunk recovery that must not reload
 * over one. The call code loads at the first idle moment; until then the answer is no.
 */
export function voiceWorkInProgress(): boolean {
  return voiceWork?.() ?? false;
}

/**
 * The update watcher of `platform/client-update.ts`, started once the browser is idle: its code
 * (and the call code it imports) is not needed to paint the first screen. On an auth page it waits
 * for a first touch or key, or a long pause, because that page is short and quiet.
 */
export function clientUpdates(): Pick<Updates, "install" | "navigated"> {
  return {
    install() {
      let stopped = false;
      let stop = () => {};
      const wait = authPath(window.location.pathname) ? whenEngaged : whenIdle;
      wait(window, async () => {
        const [{ clientUpdates: watcher }, calls] = await Promise.all([
          import("./platform/client-update"),
          import("./calls/call-activity"),
        ]);
        voiceWork = calls.voiceWorkInProgress;
        loaded = watcher();
        if (!stopped) stop = loaded.install();
      });
      return () => {
        stopped = true;
        stop();
      };
    },
    navigated() {
      loaded?.navigated();
    },
  };
}
