// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The approval card's Allow in this chat on the phone (dozo-ask-label.ts, wired into
// ask-action-label.ts by dozo/brand/brand.json). Runs on the staged tree.

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  Pressable: ({ children }: { children?: ReactNode }) => createElement("button", null, children),
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  TextInput: () => null,
  View: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../../lib/native/native", () => ({ native: {} }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement("button", { type: "button", onClick: onPress }, label),
}));

import { AskActions } from "./AskActions";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("offers Allow in this chat beside Always allow and sends its id", async () => {
  const onAnswer = vi.fn(async () => undefined);
  const actions = [
    { id: "allow", label: "Allow once" },
    { id: "allow_chat", label: "Allow in this chat" },
    { id: "always", label: "Always allow example.com" },
    { id: "deny", label: "Deny" },
  ];
  await act(async () =>
    root.render(
      <AskActions actions={actions} approval site="example.com" onAnswer={onAnswer} />,
    ),
  );
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((item) => item.textContent)).toEqual([
    "Allow once",
    "Allow in this chat",
    "Always allow example.com",
    "Deny",
  ]);
  await act(async () => buttons[1]!.click());
  expect(onAnswer).toHaveBeenCalledWith("allow_chat");
});
