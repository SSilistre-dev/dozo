import { Trans } from "@lingui/react/macro";
import { MODEL_KEY_REJECTED_ERROR } from "@rakazo/contracts";
import { DOZO_FEATURED_MODEL_OPTIONS } from "@rakazo/core";
import { translateRunError } from "@rakazo/i18n/run-error";
import { Button } from "@rakazo/ui-web";
import type { ComponentProps } from "react";
import { useEffect, useMemo, useRef } from "react";
import { rpc } from "../../lib/query/rpc";
import { DozoLocalModels } from "../dozo-local-models";
import { ModelStep as UpstreamModelStep } from "./model-step";
import type { OnboardingModel } from "./use-onboarding-model";

type Option = OnboardingModel["providerOptions"]["main"][number];

/**
 * Whether the deployment sells model credits. Onboarding offers credits only then: picking them
 * while they are not on sale went back to the same step. Unknown counts as not on sale. A server
 * without billing (`billingEnabled` from `me`) has no billing routes, so it is not asked.
 */
export async function dozoCreditsOnSale(
  billingEnabled: boolean,
  signal: AbortSignal,
): Promise<boolean> {
  if (!billingEnabled) return false;
  return rpc.billing.status(undefined, { signal }).then(
    (status) => status.creditPurchasesEnabled !== false,
    () => false,
  );
}

/**
 * The featured ways to connect, then upstream's own choice that is no provider (credits, when
 * offered); upstream folds the rest under "More providers". The order comes from the featured list.
 */
export function dozoProviderChoices(options: OnboardingModel["providerOptions"]): {
  main: Option[];
  rest: Option[];
  first: Option | undefined;
} {
  const all = [...options.main, ...options.rest.map((option) => ({ ...option, signIn: false }))];
  const featured = DOZO_FEATURED_MODEL_OPTIONS.flatMap((value) =>
    all.filter((option) => option.value === value),
  );
  // Credits stay in the short list, at its end as upstream has them.
  const extras = options.main.filter(
    (option) => !DOZO_FEATURED_MODEL_OPTIONS.includes(option.value),
  );
  const main = [...featured, ...extras];
  const shown = new Set(main.map((option) => option.value));
  return {
    main,
    rest: all.filter((option) => !shown.has(option.value)),
    first: featured[0],
  };
}

/**
 * Upstream's model step with a short provider list, a preselected provider, a plain message for a
 * rejected key, a way past the step, and the local-model panel under it.
 *
 * The local panel reloads: the page reads `me` once on mount with a direct `rpc.me` call, not a
 * query, so the reload re-derives the step from `needsModel`. "Later" is
 * handed `goTo("bot")` by an anchored rule, so it creates the first bot exactly as a connection
 * does; the app without a model refuses a send with a link to connect one.
 */
export function ModelStep({
  model,
  fieldId,
  onLater,
  ...rest
}: ComponentProps<typeof UpstreamModelStep> & { onLater?: () => void }) {
  const options = model.providerOptions;
  const choices = useMemo(() => dozoProviderChoices(options), [options]);

  const preselected = useRef(false);
  const { chooseProvider, credits, providerValue } = model;
  const first = choices.first?.value;
  useEffect(() => {
    if (preselected.current || !first) return;
    preselected.current = true;
    // Choosing an explicit subscription starts OAuth. Only a user click can request that.
    if (providerValue === null && !credits && !first.endsWith(":sign-in")) chooseProvider(first);
  }, [first, providerValue, credits, chooseProvider]);

  const rejected = model.error === MODEL_KEY_REJECTED_ERROR;
  useEffect(() => {
    if (!rejected) return;
    const field = document.getElementById(`${fieldId}-api-key`);
    if (!(field instanceof HTMLInputElement)) return;
    field.focus();
    field.select();
  }, [rejected, fieldId]);

  const shown: OnboardingModel = {
    ...model,
    providerOptions: { main: choices.main, rest: choices.rest },
    // The shared message for a rejected key, already translated.
    error: rejected
      ? translateRunError("{provider} rejected the API key. Check your connection settings.", {
          provider: model.selected?.providerName ?? model.provider,
        })
      : model.error,
  };

  return (
    <>
      <UpstreamModelStep {...rest} model={shown} fieldId={fieldId} />
      {onLater ? (
        <Button variant="ghost" className="mt-2 -ml-3 text-muted-foreground" onClick={onLater}>
          <Trans>Later</Trans>
        </Button>
      ) : null}
      <div className="mt-6">
        <DozoLocalModels onConnected={() => window.location.assign("/onboarding")} />
      </div>
    </>
  );
}
