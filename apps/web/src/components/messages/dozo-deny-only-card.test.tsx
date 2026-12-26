// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Another member's card that uses a saved card or pays, as its Space's owner sees it (denyOnly,
// packages/core/src/dozo-offered-answers.ts and the rule on AskCard.tsx). Runs on the staged tree.

vi.mock("@rakazo/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useLinkFavicon: () => ({ icon: null, unusable: () => undefined }),
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: {},
  rpcForSpace: () => ({}),
  createSpaceRpc: () => ({}),
  selectedSpaceId: () => null,
}));
vi.mock("../vault/use-vault-contacts", () => ({ useVaultContacts: () => [] }));

import type { AskBlock } from "./AskCard";
import { AskCard } from "./AskCard";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const payment: AskBlock = {
  kind: "ask",
  text: "Pay $40 at shop.example?",
  approvalEffectId: "effect-1",
  status: "pending",
  actions: [
    { id: "allow", label: "Allow once" },
    { id: "deny", label: "Deny" },
  ],
};

async function render(block: AskBlock) {
  const onAnswer = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <AskCard
        block={block}
        canAnswer
        canDismiss={false}
        onAnswer={onAnswer}
        onDismiss={vi.fn()}
      />,
    ),
  );
  return onAnswer;
}

const buttons = () => [...container.querySelectorAll("button")].map((node) => node.textContent);

it("offers the owner only Deny, drawn as on any approval card", async () => {
  await render(payment);
  const whole = buttons();
  expect(whole).toContain("Allow once");
  const onAnswer = await render({ ...payment, denyOnly: true } as AskBlock);
  // The same Deny button as on the whole card, not a lettered option.
  expect(buttons()).toEqual(whole.filter((label) => label !== "Allow once"));
  await act(async () =>
    [...container.querySelectorAll("button")].find((node) => node.textContent === "Deny")!.click(),
  );
  expect(onAnswer).toHaveBeenCalledWith("deny");
});

const note = () => container.querySelector("p")?.textContent ?? null;

it("tells the owner why only Deny is offered: a payment is named, anything else is an action", async () => {
  await render({ ...payment, denyOnly: "payment" } as AskBlock);
  expect(note()).toBe("Only the member who started the request can allow this payment.");
  await render({ ...payment, denyOnly: "action" } as AskBlock);
  expect(note()).toBe("Only the member who started the request can allow this action.");
});

it("says nothing on a card the viewer may allow", async () => {
  await render(payment);
  expect(note()).toBeNull();
});
