// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetI18nForTests } from "../../lib/i18n/i18n";
import { VaultItemEditor } from "./vault-item-editor";

const { element } = vi.hoisted(() => ({
  element:
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, null, children),
}));

vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../../lib/native/native", () => ({
  native: {},
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("react-native", () => ({
  Modal: element("div"),
  Platform: { OS: "ios" },
  ScrollView: element("div"),
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  Text: element("span"),
  TextInput: ({
    accessibilityLabel,
    value,
    maxLength,
    onChangeText,
  }: {
    accessibilityLabel?: string;
    value?: string;
    maxLength?: number;
    onChangeText?: (text: string) => void;
  }) =>
    createElement("input", {
      "aria-label": accessibilityLabel,
      value,
      maxLength,
      onChange: (event: { target: { value: string } }) => onChangeText?.(event.target.value),
    }),
  View: element("div"),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({}) }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../ui/menu-picker", () => ({ MenuPicker: () => null }));
vi.mock("./login-fields-editor", () => ({ LoginFieldsEditor: () => null }));
vi.mock("../native/sheet-bar", () => import("../native/sheet-bar.test-support"));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label }: { label: string }) =>
    createElement("button", { type: "button" }, label),
}));
vi.mock("../native/native-segmented-control", () => ({ NativeSegmentedControl: () => null }));
vi.mock("../settings/settings-group", () => ({ SettingsRow: () => null }));

let container: HTMLDivElement;
let root: Root;

// Runs on the branded tree, where an anchored rule shows the card's expiry as MM/YY while typed.

beforeEach(async () => {
  resetI18nForTests();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(VaultItemEditor, { kind: "card", onClose: () => {}, onSave: async () => {} }),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const expiry = () =>
  [...container.querySelectorAll("input")].find(
    (node) => node.getAttribute("aria-label") === "Expiry",
  )!;
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(expiry(), text);
    expiry().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows the expiry as MM/YY while it is typed", async () => {
  await type("0");
  expect(expiry().value).toBe("0");
  await type("01");
  expect(expiry().value).toBe("01");
  await type("014");
  expect(expiry().value).toBe("01/4");
  await type("0140");
  expect(expiry().value).toBe("01/40");
});

it("keeps a pasted four-digit year and gives a one-digit month its zero", async () => {
  await type("12/2040");
  expect(expiry().value).toBe("12/2040");
  await type("1/40");
  expect(expiry().value).toBe("01/40");
});
