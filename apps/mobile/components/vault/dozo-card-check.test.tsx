// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDozoCardCheck } from "./dozo-card-check";

vi.mock("react-native", () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: ({ children }: { children?: ReactNode }) => <p data-testid="errors">{children}</p>,
}));
vi.mock("../../lib/appearance/appearance", () => ({
  mobileTokens: () => ({ destructive: "red" }),
}));
vi.mock("../../lib/native/native", () => ({
  useThemedStyles: <T,>(factory: () => T) => factory(),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));

type Check = ReturnType<typeof useDozoCardCheck>;
let check: Check;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Harness(props: {
  kind: string;
  draft: { number: string; expiry: string; cvc: string };
  saved?: { expMonth: number; expYear: number };
}) {
  check = useDozoCardCheck(props.kind, props.draft, props.saved);
  return <>{check.errors}</>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(props: Parameters<typeof Harness>[0]) {
  await act(async () => root.render(<Harness {...props} />));
}
async function leave(field: "number" | "expiry" | "cvc") {
  await act(async () => check.field(field).onBlur());
}
const errors = () => host.querySelector('[data-testid="errors"]')?.textContent ?? null;

const VISA = "4242 4242 4242 4242";

describe("the card sheet's checks", () => {
  it("keeps Save off for a wrong card, and says why only once a field is left", async () => {
    await render({ kind: "card", draft: { number: "4242", expiry: "13/30", cvc: "12" } });
    expect(check.blocked).toBe(true);
    expect(errors()).toBeNull();
    await leave("number");
    await leave("expiry");
    await leave("cvc");
    expect(errors()).toBe(
      "Enter a valid card number.\nEnter the expiry as MM/YY.\nEnter the 3 or 4 digits of the security code.",
    );
    expect(check.field("number").accessibilityHint).toBe("Enter a valid card number.");
  });

  it("refuses a card whose month has passed, unless the saved card has that month", async () => {
    const draft = { number: VISA, expiry: "01/20", cvc: "123" };
    await render({ kind: "card", draft });
    expect(check.blocked).toBe(true);
    expect(errors()).toBe("This card has expired.");
    expect(check.field("expiry").accessibilityHint).toBe("This card has expired.");
    await render({ kind: "card", draft, saved: { expMonth: 1, expYear: 2020 } });
    expect(check.blocked).toBe(false);
    expect(errors()).toBeNull();
  });

  it("says nothing of an empty field, as the sheet empties the number when it saves", async () => {
    await render({ kind: "card", draft: { number: "", expiry: "12/99", cvc: "" } });
    await leave("number");
    expect(check.blocked).toBe(true);
    expect(errors()).toBeNull();
  });

  it("lets a good card and any other kind through", async () => {
    await render({ kind: "card", draft: { number: VISA, expiry: "12/99", cvc: "" } });
    expect(check.blocked).toBe(false);
    await render({ kind: "login", draft: { number: "", expiry: "", cvc: "" } });
    expect(check.blocked).toBe(false);
    await leave("number");
    expect(check.field("number").accessibilityHint).toBeUndefined();
  });
});
