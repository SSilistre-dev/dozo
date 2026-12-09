import type { Actor } from "@rakazo/contracts";
import { ClientError, MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import { chooseFocus, promptFocus } from "./account/onboarding.js";
import type { RouterDeps } from "./router.js";
import { botsRunOwnModels, modelSetup } from "./routes/shared.js";

type OnboardingDeps = Parameters<typeof promptFocus>[0];

/**
 * The scripted focus card ("What do you want me on first?") and its app cards, only for a bot that
 * can run: the same test a send passes. Without a model the card is not posted, and one posted
 * earlier is refused with the send's own sentence instead of answering as if the bot could work.
 * Anchored rules in routes/onboarding.ts take both names from here.
 */
export function dozoFocus(deps: RouterDeps) {
  const cannotRun = async (actor: Actor, botId: string) =>
    (await modelSetup(deps, actor)).needsModel && !(await botsRunOwnModels(deps, actor, [botId]));
  return {
    async promptFocus(onboardingDeps: OnboardingDeps, actor: Actor, botId: string) {
      if (await cannotRun(actor, botId)) return;
      await promptFocus(onboardingDeps, actor, botId);
    },
    async chooseFocus(
      onboardingDeps: OnboardingDeps,
      actor: Actor,
      botId: string,
      optionId: string,
    ) {
      if (await cannotRun(actor, botId))
        throw new ClientError("BAD_REQUEST", MODEL_REQUIRED_SEND_ERROR);
      return chooseFocus(onboardingDeps, actor, botId, optionId);
    },
  };
}
