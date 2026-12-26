import { useLingui } from "@lingui/react/macro";
import type { DozoCardField } from "@rakazo/contracts";
import { dozoCardProblems } from "@rakazo/contracts";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useThemedStyles } from "../../lib/native/native";

const FIELDS: DozoCardField[] = ["number", "expiry", "cvc"];

/**
 * The card sheet's own checks, the web editor's rules: a field says what is wrong with it once
 * the person leaves it, and an expiry whose month has passed is refused, at once, unless the saved
 * card has it. Save stays off while any field is wrong.
 */
export function useDozoCardCheck(
  kind: string,
  draft: { number: string; expiry: string; cvc: string },
  saved: { expMonth: number; expYear: number } | undefined,
) {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const [shown, setShown] = useState<ReadonlySet<DozoCardField>>(new Set());
  const problems = kind === "card" ? dozoCardProblems(draft, saved, new Date()) : {};
  const message = (field: DozoCardField) => {
    const problem = problems[field];
    // An empty field says nothing: Save is off, and the sheet empties the number and code itself
    // when it saves or closes. A month that has passed is said at once, without leaving the field.
    if (!problem || !draft[field] || !(shown.has(field) || problem === "expired")) return undefined;
    if (field === "number") return t`Enter a valid card number.`;
    if (field === "cvc") return t`Enter the 3 or 4 digits of the security code.`;
    return problem === "expired" ? t`This card has expired.` : t`Enter the expiry as MM/YY.`;
  };
  const messages = FIELDS.flatMap((field) => message(field) ?? []);
  return {
    blocked: FIELDS.some((field) => problems[field]),
    /** Props for a field's input: it is checked when left, and a screen reader hears why. */
    field: (field: DozoCardField) => ({
      onBlur: () => setShown((before) => new Set([...before, field])),
      accessibilityHint: message(field),
    }),
    errors: messages.length ? (
      <Text accessibilityLiveRegion="polite" style={styles.error}>
        {messages.join("\n")}
      </Text>
    ) : null,
  };
}

function createStyles() {
  return StyleSheet.create({ error: { color: mobileTokens().destructive, fontSize: 13 } });
}
