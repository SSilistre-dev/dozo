import type { ByokInterval, ByokTier } from "./billing/billing.js";
import type { ComputerSize, DevSandboxSize } from "./computers/computer.js";

/** A computer hour on a provider without size reporting counts as the largest size. */
export const SANDBOX_HOURLY_COST_MICROS = 200_000;
export const SANDBOX_SIZE_HOURLY_COST_MICROS = {
  standard: 50_000,
  large: 100_000,
  xlarge: SANDBOX_HOURLY_COST_MICROS,
} satisfies Record<ComputerSize, number>;
export const DEV_SANDBOX_SIZE_HOURLY_COST_MICROS = {
  small: 25_000,
  ...SANDBOX_SIZE_HOURLY_COST_MICROS,
} satisfies Record<DevSandboxSize, number>;

export const TRIAL_SANDBOX_ALLOWANCE_CENTS = 100;
export const CREDITS_SANDBOX_ALLOWANCE_PERCENT = 20;
export const SPEECH_ALLOWANCE_PERCENT = 20;
export const MEDIA_ALLOWANCE_CENTS = 100;

/**
 * Dozo's own-model plans. Tier ids and price lookup keys stay upstream's.
 *
 * Free is permanent and takes no card: bots run on the member's own model connection and there is
 * no hosted computer. Premium and Premium Plus keep upstream's Pro and Max terms, except that
 * Premium has no yearly price: it is offered monthly only.
 *
 * This is the one place a price changes: `monthlyPriceCents` and `annualPriceCents` below. They
 * are pinned to the amounts Dozo has always offered, so a change in upstream's prices does not
 * move them. Existing subscribers keep the price they signed up at.
 *
 * No plan includes hosted AI: upstream's included monthly AI credit and its "N× AI usage" labels
 * are turned off here (`includedCreditCents: 0`, `aiUsageMultiple: 1`), and monthly credits stay a
 * separate purchase.
 *
 * Only the plans in `DOZO_PLANS_OFFERED` are offered: Premium Plus is not, though an admin can still
 * grant it with all its terms. An offered plan is sold only once it is also in
 * `DOZO_PLANS_ON_SALE`; until then it is shown as coming soon and the server refuses every checkout
 * and plan change that would bill it.
 *
 * The shared space (`sharedSpaceBytes`, the bytes of files an organization may keep on a server
 * that bills) and the computer allowance set here are each plan's terms: what the landing page
 * shows, and what holds until an admin sets another value on the admin plans page
 * (`packages/db/src/dozo-plan-quotas.ts`). Upstream's tiers carry no shared space, so an unbranded
 * build has no limit.
 *
 * `computers` is how many computers one person may have in use across their Spaces: Premium's one
 * is the Team Computer its bots share, with no computer of a bot's own. Free has none to count
 * (it has no hosted computer), so its limit is whatever the site sets.
 */
export interface ByokTierTerms {
  name: string;
  monthlyPriceCents: number | null;
  annualPriceCents: number | null;
  computerAllowanceCents: number;
  computerSize: ComputerSize;
  includedCreditCents: number;
  aiUsageMultiple: number;
  sharedSpaceBytes: number;
  computers: number;
}

const MB = 1024 * 1024;
const noHostedAi = { includedCreditCents: 0, aiUsageMultiple: 1 };
const free = {
  name: "Free",
  monthlyPriceCents: null,
  annualPriceCents: null,
  computerAllowanceCents: 0,
  computerSize: "standard",
  ...noHostedAi,
  sharedSpaceBytes: 500 * MB,
  computers: 0,
} satisfies ByokTierTerms;
const premium = {
  name: "Premium",
  monthlyPriceCents: 4900,
  annualPriceCents: null,
  computerAllowanceCents: 2000,
  computerSize: "large",
  ...noHostedAi,
  sharedSpaceBytes: 2 * 1024 * MB,
  computers: 1,
} satisfies ByokTierTerms;
const premiumPlus = {
  name: "Premium Plus",
  monthlyPriceCents: 9900,
  annualPriceCents: 94800,
  computerAllowanceCents: 4000,
  computerSize: "xlarge",
  ...noHostedAi,
  sharedSpaceBytes: 5 * 1024 * MB,
  computers: 3,
} satisfies ByokTierTerms;

export const BYOK_TIERS = {
  standard: free,
  pro: premium,
  max: premiumPlus,
} satisfies Record<ByokTier, ByokTierTerms>;

/** The paid plans offered, in Billing and on the landing page. */
export const DOZO_PLANS_OFFERED: readonly ByokTier[] = ["pro"] as const;

/** The offered plans on sale. Selling Premium is adding `"pro"` here. */
export const DOZO_PLANS_ON_SALE: readonly ByokTier[] = [] as const;

/** Whether Billing offers `tier`, as on sale or coming soon. */
export function planOffered(tier: ByokTier): boolean {
  return DOZO_PLANS_OFFERED.includes(tier);
}

/** Whether a checkout or plan change may bill `tier`. */
export function planOnSale(tier: ByokTier): boolean {
  return planOffered(tier) && DOZO_PLANS_ON_SALE.includes(tier);
}

/** A listed price does not authorize a sale. An existing subscription keeps its own price. */
export function byokTierPriceCents(tier: ByokTier, interval: ByokInterval): number | null {
  const terms = BYOK_TIERS[tier];
  return interval === "year" ? terms.annualPriceCents : terms.monthlyPriceCents;
}
