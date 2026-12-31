import type { BillingConfiguration, ByokTierTerms } from "@rakazo/contracts";
import { BYOK_TIERS, SANDBOX_SIZE_HOURLY_COST_MICROS } from "@rakazo/contracts";

const rates = SANDBOX_SIZE_HOURLY_COST_MICROS;

/** The provider's cost for these services has never been part of Dozo's model-credit purchase. */
export function deploymentPays(kind: string): boolean {
  return kind === "web_search" || kind === "meeting" || kind === "telephony";
}

/** Keep Dozo's tariffs when upgrading an installation that has never needed billing JSON. */
const kinds: BillingConfiguration["kinds"] = {
  model: { multiple: 1 },
  paid_service: { multiple: 1.2 },
  speech: { multiple: 1 },
  image: { multiple: 1 },
  video: { multiple: 1 },
  computer: {
    unitPricesUsd: {
      "standard-hour": rates.standard / 1_000_000,
      "large-hour": rates.large / 1_000_000,
      "xlarge-hour": rates.xlarge / 1_000_000,
    },
  },
  meeting: { multiple: 1 },
  telephony: { multiple: 1 },
  web_search: { multiple: 1 },
};

/** An operator can configure service tariffs and caps. Only the Dozo catalog sets plan terms. */
export function dozoBillingConfiguration(input?: BillingConfiguration): BillingConfiguration {
  function plan<Price extends number | null>(
    terms: ByokTierTerms & { monthlyPriceCents: Price },
    limits: BillingConfiguration["plans"]["pro"]["limits"] = {},
  ) {
    return {
      name: terms.name,
      monthlyPriceCents: terms.monthlyPriceCents,
      annualPriceCents: terms.annualPriceCents,
      computerSize: terms.computerSize,
      computerAllowanceCents: terms.computerAllowanceCents,
      includedCreditCents: terms.includedCreditCents,
      legacyPriceCents: null,
      limits,
    };
  }
  return {
    kinds: input?.kinds ?? kinds,
    plans: {
      trial: { includedCreditCents: 0, limits: input?.plans.trial.limits ?? {} },
      standard: plan(BYOK_TIERS.standard, input?.plans.standard.limits),
      pro: plan(BYOK_TIERS.pro, input?.plans.pro.limits),
      max: plan(BYOK_TIERS.max, input?.plans.max.limits),
    },
  };
}
