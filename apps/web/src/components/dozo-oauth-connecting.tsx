import { Trans } from "@lingui/react/macro";
import { Shimmer } from "./ai/primitives";

/** The busy label on the sign-in step's submit button. */
export function DozoOAuthConnecting() {
  return (
    <Shimmer>
      <Trans>Connecting…</Trans>
    </Shimmer>
  );
}
