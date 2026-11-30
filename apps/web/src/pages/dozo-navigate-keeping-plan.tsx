import { useEffect } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { planIntentFromParams, savePlanIntent } from "../lib/dozo-plan-intent";

/**
 * Where a signed-in account lands from the sign-in or sign-up address: a plan the link names is
 * kept first, so a member already signed in who picks a plan on the landing page is offered it.
 * Its own file so the sign-in page does not load the app shell with it.
 */
export function NavigateKeepingPlan({ to }: { to: string }) {
  const [params] = useSearchParams();
  const intent = planIntentFromParams(params.get("plan"), params.get("period"));
  const tier = intent?.tier;
  const period = intent?.period;
  // Before the redirect lands: this runs in the same commit as the redirect's own effect.
  useEffect(() => {
    if (tier && period) savePlanIntent({ tier, period });
  }, [tier, period]);
  return <Navigate to={to} replace />;
}
