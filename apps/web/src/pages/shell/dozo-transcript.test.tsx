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

const card = (id: string, runId: string, actions: string[]) =>
  ({
    id,
    runId,
    blocks: [
      {
        kind: "ask",
        text: `Send ${id}?`,
        approvalEffectId: `effect-${id}`,
        status: "pending",
        actions: actions.map((action) => ({ id: action, label: action })),
      },
    ],
  }) as unknown as ThreadMessage;

// Another member's card as the transcript view hands it on: only the answers the server takes.
const messages = [
  card("own", "run-own", ["allow", "always", "deny"]),
  card("member", "run-member", ["allow", "deny"]),
];

it("answers several cards through the chat's own answer, with the answers all of them take", async () => {
  const onAnswer = vi.fn(async () => {});
  const props = {
    transcript: { messages },
    answerableAskIds: new Set(["own", "member"]),
    onAnswer,
  } as unknown as ComponentProps<typeof Transcript>;
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Transcript {...props} />
      </QueryClientProvider>,
    ),
  );
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((node) => node.textContent === name)!;
  await act(async () => button("Answer several").click());
  expect(button("Always allow").disabled).toBe(true);
  await act(async () => button("Deny").click());
  await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(2));
  expect(onAnswer).toHaveBeenCalledWith(messages[1], "deny");
});
