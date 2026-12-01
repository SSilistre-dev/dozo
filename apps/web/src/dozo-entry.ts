import { bestEffort } from "@rakazo/logging/best-effort";
import { startInStages } from "./dozo-entry-stages";

// The page's entry script (index.html names it through an anchored rule). It evaluates the startup
// code in the order main.tsx imports it, a part per task; see dozo-entry-stages.ts.
void bestEffort(
  "start the app",
  startInStages([
    () => import("./dozo-entry-framework"),
    () => import("./zod-config"),
    () => import("./monitoring-bootstrap"),
    () => import("./lib/dozo-boot"),
    () => import("./main"),
  ]),
);
