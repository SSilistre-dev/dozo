import { PlanUsage as UpstreamPlanUsage } from "./billing/PlanUsage";
import { DozoCacheSavings } from "./dozo-cache-savings";

/** Settings > Usage's allowances and credits, then this period's cache share. */
export function PlanUsage() {
  return (
    <>
      <UpstreamPlanUsage />
      <DozoCacheSavings />
    </>
  );
}
