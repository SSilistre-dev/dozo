import { dozoBotCallsContract } from "./dozo-bot-calls.js";
import { dozoBotSharesContract } from "./dozo-bot-shares.js";
import { dozoBotStatsContract } from "./dozo-bot-stats.js";
import { dozoBotTrustContract } from "./dozo-bot-trust.js";
import { dozoChatContextContract } from "./dozo-chat-context.js";
import { dozoComputerWallContract } from "./dozo-computer-wall.js";
import { dozoGroupLeaderContract } from "./dozo-group-leader.js";
import { dozoNotifyLevelsContract } from "./dozo-notify-levels.js";
import { dozoPortPreviewContract } from "./dozo-port-preview.js";
import { dozoReplaysContract } from "./dozo-replays.js";
import { dozoShareLinksContract } from "./dozo-share-links.js";
import { dozoSpokenBriefingsContract } from "./dozo-spoken-briefings.js";
import { dozoWaitingWorkContract } from "./dozo-waiting-work.js";

export * from "./dozo-bot-calls.js";
export * from "./dozo-bot-shares.js";
export * from "./dozo-bot-stats.js";
export * from "./dozo-bot-trust.js";
export * from "./dozo-chat-context.js";
export * from "./dozo-computer-wall.js";
export * from "./dozo-group-leader.js";
export * from "./dozo-night-notes.js";
export * from "./dozo-notify-levels.js";
export * from "./dozo-port-preview.js";
export * from "./dozo-replays.js";
export * from "./dozo-share-links.js";
export * from "./dozo-spoken-briefings.js";
export * from "./dozo-waiting-work.js";

type DozoFeaturesContract = {
  dozoBotStats: typeof dozoBotStatsContract;
  dozoBotCalls: typeof dozoBotCallsContract;
  dozoComputerWall: typeof dozoComputerWallContract;
  dozoShareLinks: typeof dozoShareLinksContract;
  dozoBotShares: typeof dozoBotSharesContract;
  dozoSpokenBriefings: typeof dozoSpokenBriefingsContract;
  dozoReplays: typeof dozoReplaysContract;
  dozoWaitingWork: typeof dozoWaitingWorkContract;
  dozoPortPreview: typeof dozoPortPreviewContract;
  dozoNotifyLevels: typeof dozoNotifyLevelsContract;
  dozoBotTrust: typeof dozoBotTrustContract;
  dozoChatContext: typeof dozoChatContextContract;
  dozoGroupLeader: typeof dozoGroupLeaderContract;
};

/**
 * The fork's feature procedures, spread into the app contract by one anchored rule. A feature adds
 * an `export *` line and one key here, in the type and in the object (its RPC namespace, `dozo`
 * first), and its routes under the same key in `apps/api/src/dozo-features.ts`.
 *
 * The type is written out: inferred, the app contract's type grows past what tsc will serialize
 * for a declaration (TS7056); written as `typeof` each contract, it stays a reference.
 */
export const dozoFeaturesContract: DozoFeaturesContract = /* @__PURE__ */ (() => ({
  dozoBotStats: dozoBotStatsContract,
  dozoBotCalls: dozoBotCallsContract,
  dozoComputerWall: dozoComputerWallContract,
  dozoShareLinks: dozoShareLinksContract,
  dozoBotShares: dozoBotSharesContract,
  dozoSpokenBriefings: dozoSpokenBriefingsContract,
  dozoReplays: dozoReplaysContract,
  dozoWaitingWork: dozoWaitingWorkContract,
  dozoPortPreview: dozoPortPreviewContract,
  dozoNotifyLevels: dozoNotifyLevelsContract,
  dozoBotTrust: dozoBotTrustContract,
  dozoChatContext: dozoChatContextContract,
  dozoGroupLeader: dozoGroupLeaderContract,
}))();
