import { useLingui } from "@lingui/react/macro";
import { typeScale } from "@rakazo/ui-tokens";
import { Text } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";

/**
 * Why another member's card offers this viewer Deny alone (denyOnly, dozo-offered-answers.ts):
 * only the run's member allows a payment (`action`: one whose page request cannot be read).
 * Nothing on any other card.
 */
export function DozoDenyOnlyNote({ block }: { block: object }) {
  const { t } = useLingui();
  if (!("denyOnly" in block)) return null;
  return (
    <Text style={{ color: mobileTokens().mutedForeground, marginTop: 8, ...typeScale.caption }}>
      {block.denyOnly === "payment"
        ? t`Only the member who started the request can allow this payment.`
        : t`Only the member who started the request can allow this action.`}
    </Text>
  );
}
