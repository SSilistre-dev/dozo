import { dozoSiteChanges } from "./dozo-admin-settings.js";
import { dozoApproveRuleCards } from "./dozo-rule-cards.js";
import type { DozoStreamCaller } from "./dozo-stream-membership.js";
import { dozoWhileAllowed } from "./dozo-stream-membership.js";
import type { RouterDeps } from "./router.js";
import { mergeStreams, withHeartbeats } from "./routes/shared.js";

/**
 * The frames of the app's one live stream: upstream's, with the site settings' signal beside them,
 * for as long as the caller may still read the Space.
 */
export function dozoAccountFrames<T>(
  deps: RouterDeps,
  context: DozoStreamCaller & Parameters<typeof withHeartbeats>[0],
  follow: (signal: AbortSignal) => AsyncGenerator<T>,
) {
  return withHeartbeats(context, (signal) =>
    dozoWhileAllowed(
      deps.prisma,
      context,
      mergeStreams(follow(signal), dozoSiteChanges(deps, signal)),
    ),
  );
}

/**
 * After a rule is saved, the person's other apps are told, and an always-allow rule approves the
 * cards waiting in this Space that it now passes.
 */
export async function dozoRuleSaved(
  deps: Parameters<typeof dozoApproveRuleCards>[0],
  actor: Parameters<typeof dozoApproveRuleCards>[1],
  rule: { effect: string },
  changed: (userId: string) => unknown,
): Promise<void> {
  await changed(actor.userId);
  if (rule.effect === "always_allow") await dozoApproveRuleCards(deps, actor);
}
