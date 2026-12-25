// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The line on another member's card the owner may only deny (denyOnly, dozo-offered-answers.ts),
// as message-bubble.tsx draws it under the card's Deny (dozo/brand/brand.json).

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => ({}) }));

import { DozoDenyOnlyNote } from "./dozo-deny-only-note";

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

const shown = async (block: object) => {
  await act(async () => root.render(<DozoDenyOnlyNote block={block} />));
  return container.textContent;
};

it("names a payment as one and any other deny-only card as an action", async () => {
  expect(await shown({ kind: "ask", denyOnly: "payment" })).toBe(
    "Only the member who started the request can allow this payment.",
  );
  expect(await shown({ kind: "ask", denyOnly: "action" })).toBe(
    "Only the member who started the request can allow this action.",
  );
});

it("says nothing on a card the viewer may allow, the run's member's own included", async () => {
  expect(await shown({ kind: "ask" })).toBe("");
});
