import { t } from "@lingui/core/macro";

/**
 * Why another member's card offers this viewer Deny alone (denyOnly, dozo-offered-answers.ts):
 * only the run's member allows a payment (`action`: one whose page request cannot be read).
 * Nothing on any other card.
 */
export function DozoDenyOnlyNote({ block }: { block: object }) {
  if (!("denyOnly" in block)) return null;
  return (
    <p className="mt-2 text-body-sm text-muted-foreground">
      {block.denyOnly === "payment"
        ? t`Only the member who started the request can allow this payment.`
        : t`Only the member who started the request can allow this action.`}
    </p>
  );
}
