import { useLingui } from "@lingui/react/macro";
import type { BillingStatus } from "@rakazo/contracts";
import { PLAN_LIMIT_CODES, planHasNoComputer, planLimitOf } from "@rakazo/contracts";
import { Disclosure } from "@rakazo/ui-web";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { useBilling } from "../../components/billing/SubscriptionGate";
import { useQueryUserId, useSpaceQueries } from "../../lib/query/query";

/**
 * The raw failure under a run error, for the deployment's admins only. Everyone else has the
 * summary above it, which already says what to do; the raw text is a provider's or server's own
 * words. The composer and routine history share this guard. A cached admin response from a
 * different session must never authorize the current account.
 * A plan limit shows its code instead (computer_not_in_plan, shared_space_full, ...): the summary
 * already says it in the UI's language, and the server's English sentence would only repeat it.
 */
export function DozoRunErrorDetails({ details }: { details: string | undefined }) {
  const client = useContext(QueryClientContext);
  const userId = useQueryUserId();
  return client && userId ? <AdminDetails key={userId} userId={userId} details={details} /> : null;
}

function AdminDetails({ userId, details }: { userId: string; details: string | undefined }) {
  const { t } = useLingui();
  const me = useQuery(useSpaceQueries().me.queryOptions());
  const billing = useBilling().status;
  if (!me.data?.isAdmin || me.data.userId !== userId) return null;
  return (
    <Disclosure className="mt-1" summary={t`Details`}>
      <pre className="mt-2 whitespace-pre-wrap break-words text-label">
        {planLimitCode(details, billing) ?? details}
      </pre>
    </Disclosure>
  );
}

/** The code of a plan limit's failure; null for any other failure. */
export function planLimitCode(
  details: string | undefined,
  billing: BillingStatus | null,
): string | null {
  const limit = details ? planLimitOf(details) : null;
  if (limit !== "computer_hours") return limit;
  return planHasNoComputer(billing)
    ? PLAN_LIMIT_CODES.computerNotInPlan
    : PLAN_LIMIT_CODES.computerHoursUsed;
}
