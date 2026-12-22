// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values),
  }),
}));
vi.mock("@rakazo/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../lib/query/rpc", () => ({ rpc: {} }));

import { DozoAnsweredMark, dozoSealsAnswer } from "./dozo-answered-mark";
import type { AskBlock } from "./messages/AskCard";
import { AskCard } from "./messages/AskCard";

const approval = (answer?: string, extra: Partial<AskBlock> = {}): AskBlock => ({
  kind: "ask",
  approvalEffectId: "effect-1",
  text: "Send the email?",
  status: answer ? "answered" : "pending",
  ...(answer ? { answer } : {}),
  actions: [
    { id: "allow", label: "Allow once" },
    { id: "always", label: "Always allow this tool" },
    { id: "deny", label: "Deny" },
  ],
  ...extra,
});

describe("which answers leave the seal", () => {
  it.each(["allow", "always", "always_any_site"])("an approval answered %s", (answer) => {
    expect(dozoSealsAnswer(approval(answer), answer)).toBe(true);
  });

  it("Allow for this run, the fork's answer for input on the bot's screen", () => {
    const block = approval("allow_run", {
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "allow_run", label: "Allow for this run" },
        { id: "deny", label: "Deny" },
      ],
    });
    expect(dozoSealsAnswer(block, "allow_run")).toBe(true);
  });

  it("Allow in this chat", () => {
    const block = approval("allow_chat", {
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "allow_chat", label: "Allow in this chat" },
        { id: "always", label: "Always allow this tool" },
        { id: "deny", label: "Deny" },
      ],
    });
    expect(dozoSealsAnswer(block, "allow_chat")).toBe(true);
  });

  it("an instruction change that was applied", () => {
    const block = approval("allow", {
      approvalEffectId: undefined,
      instructionUpdate: {
        botId: "bot",
        before: "",
        after: "Plan",
      } as AskBlock["instructionUpdate"],
    });
    expect(dozoSealsAnswer(block, "allow")).toBe(true);
  });

  it.each([
    ["a refusal", approval("deny"), "deny"],
    ["an expired card", approval("allow", { expired: true }), "allow"],
    ["no answer yet", approval(), undefined],
    [
      "a question, which is not an approval",
      { kind: "ask", text: "Draft ready?", status: "answered", answer: "approved" } as AskBlock,
      "approved",
    ],
  ])("never %s", (_name, block, answer) => {
    expect(dozoSealsAnswer(block, answer)).toBe(false);
  });
});

describe("the answered approval card", () => {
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

  async function render(block: AskBlock, onAnswer = async () => undefined) {
    await act(async () =>
      root.render(
        <AskCard block={block} canAnswer canDismiss onAnswer={onAnswer} onDismiss={onAnswer} />,
      ),
    );
  }
  const seal = () => container.querySelector(".dozo-hanko");

  it("an allowed card carries the seal in place of the tick, hidden from assistive technology", async () => {
    await render(approval("allow"));
    await vi.waitFor(() => expect(seal()).not.toBeNull());
    expect(seal()?.getAttribute("aria-hidden")).toBe("true");
    expect(seal()?.textContent).toBe("承認");
    expect(container.textContent).toContain("Allowed once");
    expect(container.querySelector("svg.lucide-check")).toBeNull();
    // A card from the history was answered earlier: its seal is already pressed.
    expect(seal()?.hasAttribute("data-stamp")).toBe(false);
  });

  it("a denied card has no seal and keeps its words", async () => {
    await render(approval("deny"));
    expect(container.textContent).toContain("Denied");
    await act(async () => undefined);
    expect(seal()).toBeNull();
  });

  it("an answer that allowed nothing keeps the tick", async () => {
    await act(async () =>
      root.render(<DozoAnsweredMark block={approval("deny")} answer="deny" fresh />),
    );
    expect(container.querySelector("svg.lucide-check")).not.toBeNull();
    expect(seal()).toBeNull();
  });

  it("an expired card keeps upstream's cross", async () => {
    await render(approval("allow", { expired: true }));
    expect(container.textContent).toContain("Expired");
    expect(container.querySelector("svg.lucide-x")).not.toBeNull();
    expect(seal()).toBeNull();
  });

  it("is stamped once, when the person allows it here", async () => {
    await render(approval());
    const allow = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Allow once",
    );
    await act(async () => allow?.click());
    await vi.waitFor(() => expect(seal()).not.toBeNull());
    expect(seal()?.hasAttribute("data-stamp")).toBe(true);
  });

  it("keeps its stylesheet out of the first paint: the seal's code and style load with it", () => {
    const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");
    const mark = read("dozo-answered-mark.tsx");
    expect(mark).not.toContain(".css");
    expect(mark).not.toMatch(/from "\.\/dozo-approval-seal"/);
    expect(read("dozo-approval-seal.tsx")).toContain('import "./dozo-approval-seal.css";');
    const css = read("dozo-approval-seal.css");
    expect(css).toContain("var(--dozo-brand-red)");
    // A vertical writing mode inside the grid frame gave the line no length (the characters
    // spilled out as a smudge in a real browser); they wrap a one-character-wide line instead.
    expect(css).not.toContain("writing-mode");
    expect(css).toMatch(/\.dozo-hanko > span \{[^}]*width: 1em;[^}]*word-break: break-all;/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    const quiet = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(quiet).toBeGreaterThan(0);
    expect(css.slice(0, quiet)).not.toMatch(/\banimation(-name)?:|\btransition:/);
  });
});
