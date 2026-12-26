import { useLingui } from "@lingui/react/macro";
import type { DozoCardField } from "@rakazo/contracts";
import { dozoCardProblems } from "@rakazo/contracts";
import { FieldError } from "@rakazo/ui-web";
import { useState } from "react";

const FIELDS: DozoCardField[] = ["number", "expiry", "cvc"];

/**
 * The card form's own checks: each field says what is wrong with it once the person leaves it or
 * tries to save, and an expiry whose month has passed is refused, at once, unless the saved card
 * has it.
 * `id` names the editor's inputs, so a message is tied to its field and a refused save focuses
 * the first wrong one.
 */
export function useDozoCardCheck({
  number,
  expiry,
  cvc,
  saved,
  id,
}: {
  number: string;
  expiry: string;
  cvc: string;
  saved: { expMonth: number; expYear: number } | undefined;
  id: (field: string) => string;
}) {
  const { t } = useLingui();
  const [shown, setShown] = useState<ReadonlySet<DozoCardField>>(new Set());
  const problems = dozoCardProblems({ number, expiry, cvc }, saved, new Date());
  const show = (fields: DozoCardField[]) => setShown((before) => new Set([...before, ...fields]));
  const message = (field: DozoCardField) => {
    const problem = problems[field];
    // A month that has passed is said at once: the expiry is often the last field typed.
    if (!problem || !(shown.has(field) || problem === "expired")) return undefined;
    if (field === "number") return t`Enter a valid card number.`;
    if (field === "cvc") return t`Enter the 3 or 4 digits of the security code.`;
    return problem === "expired" ? t`This card has expired.` : t`Enter the expiry as MM/YY.`;
  };
  const errorId = (field: DozoCardField) => id(`${field}-error`);
  const error = (field: DozoCardField) => {
    const text = message(field);
    return text ? (
      <FieldError id={errorId(field)} className="-mt-2">
        {text}
      </FieldError>
    ) : null;
  };
  return {
    /** Props for a field's input: it is checked when left, and points at its message. */
    field: (field: DozoCardField) => ({
      onBlur: () => show([field]),
      "aria-invalid": message(field) ? true : undefined,
      "aria-describedby": message(field) ? errorId(field) : undefined,
    }),
    error,
    /** The expiry's and security code's messages, each under its own column, when either has one. */
    rowErrors: () =>
      message("expiry") || message("cvc") ? (
        <>
          <div>{error("expiry")}</div>
          <div>{error("cvc")}</div>
        </>
      ) : null,
    /**
     * For a card, whether a save must stop: every wrong field then says why and the first one
     * takes focus. Any other kind never stops here.
     */
    stops: (kind: string) => {
      if (kind !== "card") return false;
      const wrong = FIELDS.filter((field) => problems[field]);
      if (!wrong.length) {
        // The save clears the number and code next, which must not read as a wrong number.
        setShown(new Set());
        return false;
      }
      show(wrong);
      document.getElementById(id(wrong[0]!))?.focus();
      return true;
    },
  };
}
