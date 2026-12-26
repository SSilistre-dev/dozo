import {
  decodeCardSecret,
  dozoCardExpiredEverywhere,
  dozoCardExpiryRefused,
} from "@rakazo/contracts";
import { VaultItemRefusedError } from "./vault-access.js";

export const DOZO_CARD_EXPIRED = "This card has expired.";

/**
 * Refuses saving a card whose month has passed. A card saved earlier keeps its own expiry, so it
 * can still be edited; only a new or changed expiry is checked. `saved` reads the stored value,
 * and only when the new one has expired.
 */
export async function dozoRefuseExpiredCard(
  plaintext: string,
  saved: (() => Promise<string | undefined>) | null,
  now = new Date(),
) {
  const card = decodeCardSecret(plaintext);
  if (!dozoCardExpiredEverywhere(card, now)) return;
  const stored = saved ? await saved() : undefined;
  let before: { expMonth: number; expYear: number } | undefined;
  try {
    before = stored === undefined ? undefined : decodeCardSecret(stored);
  } catch {
    // Not a card (an older shape, another kind): there is no saved expiry to keep.
    before = undefined;
  }
  if (dozoCardExpiryRefused(card, before, true)) throw new VaultItemRefusedError(DOZO_CARD_EXPIRED);
}
