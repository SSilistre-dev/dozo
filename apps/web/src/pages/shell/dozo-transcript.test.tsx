// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ThreadMessage } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The chat's transcript with its waiting approval cards answered together (brand.json). The
// transcript itself is upstream's; here it only draws each card's way to open them together.

vi.mock("./chat/transcript", async () => {
  const { DozoBulkApprovalsTrigger } = await import(
    "../../components/messages/dozo-bulk-approvals"
  );
  return {
    Transcript: ({ transcript }: { transcript: { messages: ThreadMessage[] } }) =>
      transcript.messages.map((message) => (
        <DozoBulkApprovalsTrigger key={message.id} approvalEffectId={`effect-${message.id}`} />
      )),
  };
});

import { Transcript } from "./dozo-transcript";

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
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const card = (id: string, runId: string) =>
  ({
    id,
    runId,
    blocks: [
      {
        kind: "ask",
        text: `Send ${id}?`,
        approvalEffectId: `effect-${id}`,
        status: "pending",
        actions: ["allow", "always", "deny"].map((action) => ({ id: action, label: action })),
      },
    ],
  }) as unknown as ThreadMessage;

const messages = [card("own", "run-own"), card("member", "run-member")];

async function render(snapshot: ComponentProps<typeof Transcript>["dozoSnapshot"]) {
  const onAnswer = vi.fn(async () => {});
  const props = {
    transcript: { messages },
    answerableAskIds: new Set(["own", "member"]),
    meId: "me",
    onAnswer,
    dozoSnapshot: snapshot,
  } as unknown as ComponentProps<typeof Transcript>;
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Transcript {...props} />
      </QueryClientProvider>,
    ),
  );
  return onAnswer;
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent === name)!;
const click = (name: string) => act(async () => button(name).click());

it("answers several cards through the chat's own answer, Always only on the viewer's runs", async () => {
  const onAnswer = await render({
    run: null,
    activeRuns: [
      { id: "run-own", status: "waiting_input", userId: "me" },
      { id: "run-member", status: "waiting_input", userId: "member" },
    ],
  } as never);
  await click("Answer several");
  await click("Always allow");
  await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
  expect(onAnswer).toHaveBeenCalledWith(messages[0], "always");
});

it("reads the chat's one run when it lists no others, and none before the chat arrives", async () => {
  await render({ run: { id: "run-member", status: "waiting_input", userId: "me" } } as never);
  await click("Answer several");
  expect(button("Always allow").disabled).toBe(false);
  await act(async () => root.unmount());
  root = createRoot(container);
  await render(null);
  await click("Answer several");
  expect(button("Always allow").disabled).toBe(true);
});
