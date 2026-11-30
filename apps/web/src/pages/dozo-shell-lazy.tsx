import { lazyComponent } from "../lib/platform/preload-recovery";

export { NavigateKeepingPlan } from "./dozo-navigate-keeping-plan";

// The signed-in app (shell, gates, layouts and callback pages) is one chunk that loads when a
// route needs it, so the sign-in page and the other signed-out pages do not download and run the
// sidebar, transcript, composer and call code first. `dozo-boot.ts` starts the same import for
// someone who has signed in here before.
const signedIn = () => import("./dozo-signed-in");

export const SubscriptionGate = lazyComponent(() => signedIn().then((m) => m.SubscriptionGate));
export const CallLayout = lazyComponent(() => signedIn().then((m) => m.CallLayout));
export const AppRailLayout = lazyComponent(() => signedIn().then((m) => m.AppRailLayout));
export const ShellPage = lazyComponent(() => signedIn().then((m) => m.ShellPage));
export const IntegrationCallbackPage = lazyComponent(() =>
  signedIn().then((m) => m.IntegrationCallbackPage),
);
export const IntegrationSetupPage = lazyComponent(() =>
  signedIn().then((m) => m.IntegrationSetupPage),
);
export const McpOAuthCallbackPage = lazyComponent(() =>
  signedIn().then((m) => m.McpOAuthCallbackPage),
);
export const SlackInstallCallbackPage = lazyComponent(() =>
  signedIn().then((m) => m.SlackInstallCallbackPage),
);
export const ComputerSignInCallbackPage = lazyComponent(() =>
  signedIn().then((m) => m.ComputerSignInCallbackPage),
);

/** A shared page opens signed out too, so it is its own chunk, not part of the signed-in one. */
export const SharedPagePage = lazyComponent(() =>
  import("./SharedPage").then((m) => m.SharedPagePage),
);
