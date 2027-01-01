import { t } from "@lingui/core/macro";

export function dozoCardActions<T extends { id: string }>(block: object, actions: T[]) {
  return "denyOnly" in block ? actions.filter((action) => action.id !== "allow") : actions;
}

/**
 * Why another member's card offers this viewer Deny alone (denyOnly, dozo-offered-answers.ts):
 * only the run's member allows a payment (`action`: one whose page request cannot be read).
 * Undefined on any other card; message-bubble.tsx draws it under the card's Deny (brand.json).
 */
export function dozoDenyOnlyNote(block: object): string | undefined {
  if (!("denyOnly" in block)) return undefined;
  return block.denyOnly === "payment"
    ? t`Only the member who started the request can allow this payment.`
    : t`Only the member who started the request can allow this action.`;
}
