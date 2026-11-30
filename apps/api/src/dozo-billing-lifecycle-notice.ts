// When billing's mails are due: the decision from a stored subscription and the reminder's job.
import { randomUUID } from "node:crypto";
import type { ByokTier } from "@rakazo/contracts";
import { BYOK_TIERS } from "@rakazo/contracts";
import type { PlanGrant } from "@rakazo/db";
import { hasBillingAccess, paidTierOf } from "@rakazo/db";
import type { NewMail, PlanEndingJob } from "./dozo-billing-lifecycle-config.js";
import {
  DAY_MS,
  MINUTE_MS,
  PLAN_ENDING_NOTICE_DAYS,
  PLAN_ENDING_TASK,
} from "./dozo-billing-lifecycle-config.js";
import type { BillingTx, Notice, Subscription } from "./dozo-billing-mails.js";
import { statusPlanEnd } from "./dozo-plan-end.js";

/** Paid up again, so the next failed payment is a new one to tell. */
const SETTLED = new Set(["active", "trialing"]);

export const planName = (tier: ByokTier | null) => (tier ? BYOK_TIERS[tier].name : null);

/**
 * Queues the reminder for the end of the plan in force when it does not renew: three days
 * ahead, or, when that has passed, just after the end, to find the end that follows it.
 */
export async function scheduleReminder(
  tx: BillingTx,
  organizationId: string,
  account: Subscription | null,
  grant: PlanGrant | null,
  now: () => Date,
) {
  const end = statusPlanEnd(account, grant, now());
  if (!end || end.renews) return;
  const at = Date.parse(end.at);
  const notice = at - PLAN_ENDING_NOTICE_DAYS * DAY_MS;
  const runAt = new Date(notice > now().getTime() ? notice : at + MINUTE_MS);
  const job: PlanEndingJob = { organizationId, endsAt: end.at };
  await tx.addJob(PLAN_ENDING_TASK, `${PLAN_ENDING_TASK}:${organizationId}`, runAt, job);
}

/** What is new to tell, and what the notice forgets because it is over. */
export function decide(account: Subscription | null, told: Notice, now: () => Date) {
  const notice = { ...told };
  const mails: NewMail[] = [];
  if (!account) return { notice, mails };
  if (account.status === "past_due") {
    if (!told.pastDueTold)
      mails.push({
        kind: "payment-failed",
        occasion: `payment-failed:${randomUUID()}`,
        details: { plan: planName(paidTierOf(account)) ?? "Dozo" },
        told: { pastDueTold: true },
      });
  } else if (account.status && SETTLED.has(account.status)) notice.pastDueTold = false;
  const subscriptionId = account.subscriptionId;
  if (subscriptionId && hasBillingAccess(account.status)) {
    if (!account.cancelAtPeriodEnd) notice.canceledSubscriptionId = null;
    else if (told.canceledSubscriptionId !== subscriptionId) {
      const end = statusPlanEnd(account, null, now());
      const plan = planName(paidTierOf(account));
      if (end && plan)
        mails.push({
          kind: "canceled",
          occasion: `canceled:${subscriptionId}:${randomUUID()}`,
          details: { plan, endsAt: end.at },
          told: { canceledSubscriptionId: subscriptionId },
        });
    }
  }
  return { notice, mails };
}
