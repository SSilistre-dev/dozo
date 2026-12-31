// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A card with several questions (dozo/brand/brand.json, message-view.tsx). Runs on the staged tree.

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
import { AskCard } from "./dozo-ask-card";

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

const choices = (...labels: string[]) =>
  labels.map((label, index) => ({ id: `choice-${index + 1}`, label }));

const card: AskBlock = {
  kind: "ask",
  text: "Which database?",
  status: "pending",
  actions: choices("Postgres", "SQLite"),
  questions: [
    { text: "Which database?", actions: choices("Postgres", "SQLite") },
    { text: "Which features?", actions: choices("Auth", "Billing", "Search"), multiSelect: true },
  ],
};

async function render(block: AskBlock, onAnswer = vi.fn(async () => {})) {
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

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.includes(name))!;
const click = (name: string) => act(async () => button(name).click());

it("sends every question's choices at once, after each has one", async () => {
  const onAnswer = await render(card);
  expect(container.textContent).toContain("Which features?");
  await click("SQLite");
  expect(button("Send").disabled).toBe(true);
  await click("Search");
  await click("Auth");
  await click("Postgres");
  await click("SQLite");
  expect(button("Postgres").getAttribute("aria-pressed")).toBe("false");
  expect(button("Search").getAttribute("aria-pressed")).toBe("true");
  await click("Send");
  expect(onAnswer).toHaveBeenCalledWith("Which database? → SQLite\nWhich features? → Auth, Search");
  // Answered: each question keeps only what was chosen, and Send is gone.
  expect(button("Billing")).toBeUndefined();
  expect(button("Send")).toBeUndefined();
});

it("keeps every option, unmarked, when the person typed their own answer", async () => {
  await render({ ...card, status: "answered", answer: "Postgres with everything" });
  expect(button("Billing").disabled).toBe(true);
  expect(button("Postgres").getAttribute("aria-pressed")).toBe("false");
});

it("leaves a one-question card to upstream's one-tap card", async () => {
  const onAnswer = await render({ ...card, questions: undefined });
  expect(container.textContent).not.toContain("Which features?");
  await click("SQLite");
  expect(onAnswer).toHaveBeenCalledWith("choice-2");
});

it("keeps a failed answer for retry and then shows the server's final choice", async () => {
  const onAnswer = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
  await render({ ...card, detail: "Report options" }, onAnswer);
  await click("Postgres");
  await click("Auth");
  await click("Send");
  expect(button("Send").disabled).toBe(false);
  expect(button("Auth").getAttribute("aria-pressed")).toBe("true");
  await click("Send");
  expect(onAnswer).toHaveBeenCalledTimes(2);
  expect(onAnswer).toHaveBeenLastCalledWith("Which database? → Postgres\nWhich features? → Auth");
  expect(button("SQLite")).toBeUndefined();
  await render({
    ...card,
    status: "answered",
    answer: "Which database? → SQLite\nWhich features? → Search",
  });
  expect(button("Postgres")).toBeUndefined();
  expect(button("Search").getAttribute("aria-pressed")).toBe("true");
});
