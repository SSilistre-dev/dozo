import { CardSecretValue, cardExpired, parseCardExpiry } from "./bot-secrets.js";

/** The card fields a typed card can be wrong in. */
export type DozoCardField = "number" | "expiry" | "cvc";
/** What is wrong with one field: `expired` is a well-formed expiry whose month has passed. */
type DozoCardProblem = "invalid" | "expired";
type Expiry = { expMonth: number; expYear: number };

/**
 * Whether a card's month has passed where the person is: it is good through the last day of its
 * month, in local time.
 */
export function dozoCardExpiredHere(card: Expiry, now: Date): boolean {
  return card.expYear * 12 + card.expMonth < now.getFullYear() * 12 + now.getMonth() + 1;
}

/**
 * Whether a card's month has passed everywhere: the server does not know the person's zone, so it
 * reads the date in the earliest one (UTC-12) and never refuses a card still good somewhere.
 */
export function dozoCardExpiredEverywhere(card: Expiry, now: Date): boolean {
  return cardExpired(card, new Date(now.getTime() - 12 * 60 * 60 * 1000));
}

/** Whether a new expiry is refused: the one a saved card already has stays, so it can be edited. */
export function dozoCardExpiryRefused(card: Expiry, saved: Expiry | undefined, expired: boolean) {
  return expired && !(saved?.expMonth === card.expMonth && saved.expYear === card.expYear);
}

/**
 * An expiry as it is typed, shown as MM/YY: the web card editor's rule. A pasted MM/YYYY keeps its
 * four-digit year, and a one-digit month closed by a separator gets its zero.
 */
export function dozoCardExpiryTyped(typed: string): string {
  const digits = typed
    .replace(/^\s*(\d)\s*(?=[/.-])/, "0$1")
    .replace(/\D/g, "")
    .slice(0, 6);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

/** What is wrong with each field of a card as typed; a field missing from the result is fine. */
export function dozoCardProblems(
  typed: { number: string; expiry: string; cvc: string },
  saved: Expiry | undefined,
  now: Date,
): Partial<Record<DozoCardField, DozoCardProblem>> {
  const problems: Partial<Record<DozoCardField, DozoCardProblem>> = {};
  if (!CardSecretValue.shape.number.safeParse(typed.number).success) problems.number = "invalid";
  const expiry = parseCardExpiry(typed.expiry);
  // The saved shape takes years 2000 to 2100 only.
  if (!expiry || expiry.expYear > 2100) problems.expiry = "invalid";
  else if (dozoCardExpiryRefused(expiry, saved, dozoCardExpiredHere(expiry, now)))
    problems.expiry = "expired";
  if (!/^(\d{3,4})?$/.test(typed.cvc.trim())) problems.cvc = "invalid";
  return problems;
}
