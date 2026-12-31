// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ThreadMessage } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Several waiting approval cards answered together (dozo/brand/brand.json). Runs on the staged tree.

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast,
}));

import { DozoBulkApprovals, DozoBulkApprovalsTrigger } from "./dozo-bulk-approvals";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of [toast, toast.success, toast.error]) mock.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const card = (id: string, runId: string, actions = ["allow", "always", "deny"], detail?: string) =>
  ({
    id,
    runId,
    blocks: [
      {
        kind: "ask",
        text: `Send ${id}?`,
        ...(detail ? { detail } : {}),
        approvalEffectId: `effect-${id}`,
        status: "pending",
        actions: actions.map((action) => ({ id: action, label: action })),
      },
    ],
  }) as unknown as ThreadMessage;

const messages = [
  card("a", "run-a", undefined, "to: sam@example.test"),
  card("b", "run-b", ["allow", "deny"]),
];

async function render(
  answer = vi.fn(async (_message: ThreadMessage, _answer: string) => {}),
  shown = messages,
) {
  await show(
    <DozoBulkApprovals messages={shown} answer={answer}>
      {shown.map((message) => (
        <DozoBulkApprovalsTrigger key={message.id} approvalEffectId={`effect-${message.id}`} />
      ))}
    </DozoBulkApprovals>,
  );
  return answer;
}

const client = new QueryClient();
const show = (node: ReactNode) =>
  act(async () => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));

const buttons = () => [...document.querySelectorAll("button")];
const button = (name: string) => buttons().find((node) => node.textContent === name)!;
const click = (node: Element) =>
  act(async () => {
    (node as HTMLElement).click();
  });
const boxes = () => [...document.querySelectorAll('[role="checkbox"]')];

it("offers the cards together only under the last of several waiting", async () => {
  await render();
  expect(buttons().filter((node) => node.textContent === "Answer several")).toHaveLength(1);
  await show(<DozoBulkApprovalsTrigger approvalEffectId="effect-a" />);
  expect(buttons()).toHaveLength(0);
  await render(undefined, [messages[0]!]);
  expect(buttons()).toHaveLength(0);
});

it("offers only the answers every chosen card takes", async () => {
  const answer = await render();
  await click(button("Answer several"));
  expect(document.body.textContent).toContain("Send a?");
  expect(document.body.textContent).toContain("to: sam@example.test");
  expect(document.body.textContent).toContain("2 selected");
  expect(button("Always allow").disabled).toBe(true);
  expect(button("Allow once").disabled).toBe(false);
  await click(boxes()[2]!);
  await click(button("Always allow"));
  expect(answer.mock.calls.map(([message, choice]) => [message.id, choice])).toEqual([
    ["a", "always"],
  ]);
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
  expect(button("Answer several")).toBeDefined();
  expect(document.body.textContent).not.toContain("1 selected");
});

it("answers only the cards still ticked, and says done when every one went through", async () => {
  const answer = await render();
  await click(button("Answer several"));
  await click(boxes()[1]!);
  expect(document.body.textContent).toContain("1 selected");
  await click(button("Deny"));
  expect(answer.mock.calls.map(([message, choice]) => [message.id, choice])).toEqual([
    ["b", "deny"],
  ]);
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
});

it("unticks and ticks every card at once", async () => {
  await render();
  await click(button("Answer several"));
  await click(boxes()[0]!);
  expect(document.body.textContent).toContain("0 selected");
  expect(button("Allow once").disabled).toBe(true);
  await click(boxes()[0]!);
  expect(document.body.textContent).toContain("2 selected");
});

it("tells a card answered first elsewhere, a refused answer and a failure apart", async () => {
  const answer = vi.fn(async (message: ThreadMessage) => {
    if (message.id === "a") throw Object.assign(new Error("answered"), { code: "CONFLICT" });
    if (message.id === "b") throw Object.assign(new Error("refused"), { code: "FORBIDDEN" });
    throw new Error("offline");
  });
  await render(answer, [...messages, card("c", "run-c")]);
  await click(button("Answer several"));
  await click(button("Allow once"));
  expect(answer).toHaveBeenCalledTimes(3);
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "1 was no longer waiting, 1 was refused, 1 could not be changed",
    ),
  );
  expect(document.body.textContent).not.toContain("3 selected");
});

it("shows a refusal alone as an error too", async () => {
  await render(
    vi.fn(async (message: ThreadMessage) => {
      if (message.id === "a") throw Object.assign(new Error("refused"), { code: "FORBIDDEN" });
    }),
  );
  await click(button("Answer several"));
  await click(button("Allow once"));
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("1 done, 1 was refused"));
  expect(document.body.textContent).not.toContain("2 selected");
});

it("closes once no card waits any more, and stays closed for the next ones", async () => {
  const answer = await render();
  await click(button("Answer several"));
  await render(answer, []);
  await vi.waitFor(() => expect(document.body.textContent).not.toContain("selected"));
  await render(answer);
  expect(document.body.textContent).not.toContain("selected");
});

it("closes without answering", async () => {
  const answer = await render();
  await click(button("Answer several"));
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.body.textContent).not.toContain("2 selected"));
  expect(answer).not.toHaveBeenCalled();
});

it("stays open while the cards are being answered", async () => {
  const gate = deferred<void>();
  const answer = vi.fn(() => gate.promise);
  await render(answer);
  await click(button("Answer several"));
  await click(button("Deny"));
  expect(button("Deny").disabled).toBe(true);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.body.textContent).toContain("2 selected");
  await act(async () => gate.resolve());
  await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
});
