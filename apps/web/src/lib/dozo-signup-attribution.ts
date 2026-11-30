import type { rememberSignupAttribution as remember } from "@rakazo/core/signup-attribution";
import { bestEffort } from "@rakazo/logging/best-effort";

type Browser = Parameters<typeof remember>[0];

const CAMPAIGN_PARAMETER = /[?&]utm_(?:source|medium|campaign|content|term)=/;

/**
 * `rememberSignupAttribution` of core, which needs the public suffix list (over a hundred kB).
 * A visit that names no campaign and comes from no other site has nothing to record, so that code
 * loads only for the visits that have.
 */
export function rememberSignupAttribution(browser: Browser): void {
  if (!browser.document.referrer && !CAMPAIGN_PARAMETER.test(browser.location.href)) return;
  void bestEffort(
    "record where the visit came from",
    import("@rakazo/core/signup-attribution").then((module) =>
      module.rememberSignupAttribution(browser),
    ),
  );
}
