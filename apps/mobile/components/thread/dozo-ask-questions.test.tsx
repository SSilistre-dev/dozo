// @vitest-environment jsdom
import type { MessageBlock } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A card with several questions on the phone (dozo/brand/brand.json, message-bubble.tsx).

const ui = vi.hoisted(() => ({ alert: vi.fn() }));

type Pressed = {
  children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  accessibilityLabel?: string;
  accessibilityState?: { checked?: boolean };
  disabled?: boolean;
  onPress?: () => void;
  style?: unknown;
};

vi.mock("react-native", () => ({
  Alert: { alert: ui.alert },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, accessibilityLabel, accessibilityState, disabled, onPress, style }: Pressed) => {
    if (typeof style === "function") style({ pressed: false });
    return (
      <button
        type="button"
        aria-label={accessibilityLabel}
        aria-checked={accessibilityState?.checked}
        disabled={disabled}
        onClick={onPress}
      >
        {typeof children === "function" ? children({ pressed: false }) : children}
      </button>
    );
  },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
}));
vi.mock("@rakazo/ui-tokens", () => ({ typeScale: { body: {}, cardTitle: {}, secondary: {} } }));
vi.mock("../../lib/api/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));
vi.mock("../../lib/appearance/appearance", () => ({
  mobileTokens: () => ({ card: "", foreground: "", mutedForeground: "", border: "", background: "" }),
}));
vi.mock("../../lib/native/native", () => ({ native: { page: "", fillPressed: "" } }));
vi.mock("../../lib/cards/ask-title", () => ({ plainAskTitle: (text: string) => text }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));

import { DozoAskQuestions, dozoIsQuestionsCard } from "./dozo-ask-questions";

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;
const choices = (...labels: string[]) =>
  labels.map((label, index) => ({ id: `choice-${index + 1}`, label }));

const card: AskBlock = {
  kind: "ask",
  text: "Which days?",
  detail: "For the weekly report",
  status: "pending",
  actions: choices("Mon", "Tue", "Wed"),
  questions: [{ text: "Which days?", actions: choices("Mon", "Tue", "Wed"), multiSelect: true }],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  ui.alert.mockReset();
});

async function draw(block: AskBlock, onAnswer: (answer: string) => Promise<void>, canAnswer = true) {
  await act(async () =>
    root.render(<DozoAskQuestions block={block} canAnswer={canAnswer} onAnswer={onAnswer} />),
  );
}
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (node) => node.getAttribute("aria-label") === name || node.textContent === name,
  );
const tap = (name: string) => act(async () => button(name)!.click());

it("takes several options of one question and sends them with one Send", async () => {
  expect(dozoIsQuestionsCard(card)).toBe(true);
  const onAnswer = vi.fn(async () => {});
  await draw(card, onAnswer);
  expect(container.textContent).toContain("For the weekly report");
  expect(button("Send")!.disabled).toBe(true);
  await tap("Wed");
  await tap("Mon");
  await tap("Wed");
  await tap("Tue");
  expect(button("Mon")!.getAttribute("aria-checked")).toBe("true");
  await tap("Send");
  expect(onAnswer).toHaveBeenCalledWith("Which days? → Mon, Tue");
  expect(button("Wed")).toBeUndefined();
  expect(button("Send")).toBeUndefined();
});

it("picks one option of a single-choice question among several", async () => {
  const block: AskBlock = {
    ...card,
    questions: [
      { text: "Which day?", actions: choices("Mon", "Tue") },
      { text: "Which time?", actions: choices("Morning", "Evening") },
    ],
  };
  const onAnswer = vi.fn(async () => {});
  await draw(block, onAnswer);
  await tap("Mon");
  await tap("Tue");
  await tap("Evening");
  await tap("Send");
  expect(onAnswer).toHaveBeenCalledWith("Which day? → Tue\nWhich time? → Evening");
});

it("says when the answer did not go through, and keeps the card open", async () => {
  await draw(card, async () => {
    throw new Error("offline");
  });
  await tap("Mon");
  await tap("Send");
  expect(ui.alert).toHaveBeenCalledWith("Could not submit answer", "Please try again.");
  expect(button("Send")).toBeDefined();
});

it("shows an answered card's choices, or every option when the answer was typed", async () => {
  await draw({ ...card, status: "answered", answer: "Which days? → Wed" }, vi.fn());
  expect(button("Mon")).toBeUndefined();
  expect(button("Wed")!.disabled).toBe(true);
  await draw({ ...card, status: "answered", answer: "every day" }, vi.fn());
  expect(button("Mon")!.getAttribute("aria-checked")).toBe("false");
  await draw({ ...card, questions: [card.questions![0]!] }, vi.fn(), false);
  expect(button("Send")).toBeUndefined();
});
