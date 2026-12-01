import { bestEffort } from "@rakazo/logging/best-effort";
import { startInStages } from "./dozo-entry-stages";

type BootWindow = Window & {
  /** Set by `public/dozo-boot.js`: stops its watch for an app whose code never runs. */
  dozoBootStarted?: () => void;
};

// The page's entry script (index.html names it through an anchored rule). It evaluates the startup
// code in the order main.tsx imports it, a part per task; see dozo-entry-stages.ts. The boot shell
// keeps watching until main.tsx has run: a held file of a later part must still end in its retry.
void bestEffort(
  "start the app",
  startInStages([
    () => import("./dozo-entry-framework"),
    () => import("./zod-config"),
    () => import("./monitoring-bootstrap"),
    () => import("./lib/dozo-boot"),
    () => import("./main"),
  ]).then(() => (window as BootWindow).dozoBootStarted?.()),
);
