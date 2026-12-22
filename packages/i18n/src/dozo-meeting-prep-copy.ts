import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { BotTemplate } from "@rakazo/contracts";

/** The "Meeting prep" template's name, summary and sample in the app's language. */
export function dozoMeetingPrepCopy(i18n: I18n): Pick<BotTemplate, "name" | "summary" | "sample"> {
  return {
    name: i18n._(msg`Meeting prep`),
    summary: i18n._(msg`A short prep note before each meeting`),
    sample: i18n._(msg`**Design review, 11:30**

With Priya, Sam and Dana (Acme)

**Agenda**
- Walk through the new onboarding flow
- Decide on the launch date
- Attached: onboarding-v3.pdf

**From before**
- Priya asked to cut the signup step on Tuesday
- Sam is still waiting on the API limits`),
  };
}
