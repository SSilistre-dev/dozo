import { dozoBotCallsRoutes } from "./dozo-bot-calls.js";
import { dozoBotShareRoutes } from "./dozo-bot-shares.js";
import { dozoBotStatsRoutes } from "./dozo-bot-stats.js";
import { dozoBotTrustRoutes } from "./dozo-bot-trust.js";
import { dozoChatContextRoutes } from "./dozo-chat-context.js";
import { dozoComputerWallRoutes } from "./dozo-computer-wall.js";
import { dozoGroupLeaderRoutes } from "./dozo-group-leader.js";
import { dozoNotifyLevelRoutes } from "./dozo-notify-levels.js";
import { dozoPortPreviewRoutes } from "./dozo-port-preview.js";
import { dozoReplayRoutes } from "./dozo-replays.js";
import { dozoShareLinkRoutes } from "./dozo-share-links.js";
import { dozoSpokenBriefingRoutes } from "./dozo-spoken-briefings.js";
import { dozoWaitingWorkRoutes } from "./dozo-waiting-work.js";
import type { RouterContext } from "./routes/context.js";

/**
 * The fork's feature procedures, spread into the router by one anchored rule. A feature adds one
 * line here, `...<its>Routes(ctx)`, returning its key of `packages/contracts/src/dozo-features.ts`.
 */
export function dozoFeatureRoutes(ctx: RouterContext) {
  return {
    ...dozoBotStatsRoutes(ctx),
    ...dozoBotCallsRoutes(ctx),
    ...dozoComputerWallRoutes(ctx),
    ...dozoShareLinkRoutes(ctx),
    ...dozoBotShareRoutes(ctx),
    ...dozoSpokenBriefingRoutes(ctx),
    ...dozoReplayRoutes(ctx),
    ...dozoWaitingWorkRoutes(ctx),
    ...dozoPortPreviewRoutes(ctx),
    ...dozoNotifyLevelRoutes(ctx),
    ...dozoBotTrustRoutes(ctx),
    ...dozoChatContextRoutes(ctx),
    ...dozoGroupLeaderRoutes(ctx),
  };
}
