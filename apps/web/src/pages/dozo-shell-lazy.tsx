import { lazyComponent } from "../lib/platform/preload-recovery";

export { NavigateKeepingPlan } from "./dozo-navigate-keeping-plan";

// Only chat routes need the transcript and composer. The early preload for a returning chat
// visitor covers both the common gate and the chat shell (server/dozo-shell-preload.ts).
const signedIn = () => import("./dozo-signed-in");

export const SubscriptionGate = lazyComponent(() => signedIn().then((m) => m.SubscriptionGate));
export const AppRailLayout = lazyComponent(() => signedIn().then((m) => m.AppRailLayout));
export const ShellPage = lazyComponent(() => import("./dozo-shell").then((m) => m.ShellPage));
export const CallLayout = lazyComponent(() =>
  import("../components/call/CallLayout").then((m) => m.CallLayout),
);
export const IntegrationSetupPage = lazyComponent(() =>
  import("./integrations/IntegrationSetup").then((m) => m.IntegrationSetupPage),
);
export const McpOAuthCallbackPage = lazyComponent(() =>
  import("./integrations/McpOAuthCallback").then((m) => m.McpOAuthCallbackPage),
);
export const SlackInstallCallbackPage = lazyComponent(() =>
  import("./integrations/SlackInstallCallback").then((m) => m.SlackInstallCallbackPage),
);
export const ComputerSignInCallbackPage = lazyComponent(() =>
  import("./settings/ComputerSignInCallback").then((m) => m.ComputerSignInCallbackPage),
);

/** A shared page opens signed out too, so it is its own chunk, not part of the signed-in one. */
export const SharedPagePage = lazyComponent(() =>
  import("./SharedPage").then((m) => m.SharedPagePage),
);
