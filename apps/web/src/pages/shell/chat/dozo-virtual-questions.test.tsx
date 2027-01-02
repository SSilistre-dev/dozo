// @vitest-environment jsdom
import type { ThreadMessage } from "@rakazo/contracts";
import { foldPeerReplies } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { toast } from "@rakazo/ui-web";
import { act, createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { rpc } from "../../../lib/query/rpc";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { ChatFindOpenContext } from "./chat-column";
import { Transcript } from "./transcript";

const actions = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
];
const ask = (second = "Second?") => ({
  kind: "ask" as const,
  text: "First?",
  status: "pending" as const,
  actions,
  questions: [
    { text: "First?", actions },
    { text: second, actions, multiSelect: true as const },
  ],
});

let root: ReturnType<typeof createQueryRoot>;
let container: HTMLDivElement;
const scrollRef = createRef<HTMLDivElement>();
const originalScrollTo = HTMLElement.prototype.scrollTo;
const answer = vi.fn(async () => {});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  HTMLElement.prototype.scrollTo = vi.fn();
  container = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(container);
  answer.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  container.remove();
  HTMLElement.prototype.scrollTo = originalScrollTo;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render({
  find = false,
  thread = "chat",
  run = "run",
  me = "user",
  account = "account",
  space = "space",
  bot = "bot",
  answered = false,
  count = 80,
  allowed = true,
  second = "Second?",
} = {}) {
  const messages: ThreadMessage[] = Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    threadId: thread,
    runId: run,
    seq: i + 1,
    role: "bot",
    createdAt: new Date(2026, 0, 1, 10, i).toISOString(),
    blocks:
      i === 1 && answered
        ? [{ ...ask(), status: "answered", answer: "Typed" }]
        : i === 1 || i === 3
          ? [ask(second)]
          : [{ kind: "text", text: `Line ${i}` }],
  }));
  const noop = () => undefined;
  const done = async () => {};
  act(() =>
    root.render(
      <QueryUserProvider value={account}>
        <SpaceRpcProvider spaceId={space}>
          <ChatFindOpenContext value={find}>
            <Transcript
              rpc={rpc}
              scrollRef={scrollRef}
              scrollRequest={null}
              onScrollRequestHandled={noop}
              followRequest={0}
              artifactTarget={{ botId: bot }}
              transcript={foldPeerReplies(messages, { includePeerReceipts: true })}
              meId={me}
              showToolActivity={false}
              olderCursor={null}
              unreadAfterSeq={null}
              loadingOlder={false}
              answerableAskIds={new Set(!allowed ? ["m3"] : ["m1", "m3"])}
              dismissableAskIds={new Set()}
              running={false}
              workingBots={[]}
              onLoadOlder={noop}
              onOpenBot={noop}
              onAnswer={answer}
              onReply={noop}
              onMarkUnread={noop}
              onQuote={noop}
              onReact={done}
              onJumpToMessage={noop}
              onOpenPeerMessages={noop}
              peerBot={noop}
              onRefresh={done}
              onBotChanged={done}
              onAddRoutine={noop}
              voiceReady={false}
              speakingMessageId={null}
              callHoldsSpeaker={false}
              onSpeak={noop}
              onOpenComputer={noop}
              onReleaseComputer={done}
            />
          </ChatFindOpenContext>
        </SpaceRpcProvider>
      </QueryUserProvider>,
    ),
  );
}

function scroll(top: number) {
  act(() => {
    scrollRef.current!.scrollTop = top;
    scrollRef.current!.dispatchEvent(new Event("scroll"));
  });
}

const row = () => container.querySelector('[data-message-id="m1"]');
const choice = (index: number) =>
  row()!.querySelectorAll<HTMLButtonElement>("[aria-pressed]")[index]!;
const picked = (index: number) => choice(index).getAttribute("aria-pressed");
const select = (index: number) => act(() => choice(index).click());
const submit = () =>
  row()?.querySelector<HTMLButtonElement>('[data-testid="question-card"] > button');
function startAnswer() {
  const request = deferred<void>();
  answer.mockImplementationOnce(() => request.promise);
  select(1);
  select(2);
  act(() => submit()!.click());
  return request;
}

// Find renders direct rows. A click there does not pin the next virtual row.
function sendThenUnmount() {
  render({ find: true });
  const request = startAnswer();
  render();
  scroll(4500);
  expect(row()).toBeNull();
  return request;
}

it("keeps a selected card mounted while an untouched card leaves the virtual window", () => {
  render();
  const first = row();
  select(1);
  expect(picked(1)).toBe("true");
  expect(container.querySelector('[data-message-id="m3"]')).not.toBeNull();
  scroll(4500);
  expect(container.querySelector('[data-message-id="m3"]')).toBeNull();
  expect(row()).toBe(first);
  scroll(0);
  expect(row()).toBe(first);
  expect(picked(1)).toBe("true");
});

it("keeps selections while Find switches between direct and virtual rows", () => {
  render();
  select(2);
  select(3);
  const virtual = row();
  render({ find: true });
  expect(row()).not.toBe(virtual);
  expect(container.querySelectorAll("[data-message-id]")).toHaveLength(80);
  expect(picked(2)).toBe("true");
  select(0);
  const direct = row();
  render();
  expect(row()).not.toBe(direct);
  expect(picked(0)).toBe("true");
  expect(container.querySelectorAll("[data-message-id]").length).toBeLessThan(60);
  expect(picked(3)).toBe("true");
});

it("keeps each card separate as new messages cross the virtualization threshold", async () => {
  render({ count: 40 });
  select(1);
  render({ count: 41 });
  expect(container.querySelector('[data-testid="transcript-virtual-list"]')).not.toBeNull();
  expect(container.querySelector('[data-message-id="m3"] [aria-pressed="true"]')).toBeNull();
  select(3);
  select(2);
  await act(async () => submit()!.click());
  expect(answer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: "m1" }),
    "First? → Beta\nSecond? → Alpha, Beta",
    undefined,
    undefined,
    undefined,
  );
});

it("retains a pending submission, retry and receipt across row unmounts until the server answers", async () => {
  const notify = vi.spyOn(toast, "error");
  const request = sendThenUnmount();
  scroll(0);
  expect(submit()!.disabled).toBe(true);
  expect(choice(1).disabled).toBe(true);
  scroll(4500);
  expect(row()).toBeNull();
  await act(async () => request.reject(new Error("offline")));
  expect(notify).toHaveBeenCalledTimes(1);
  scroll(0);
  expect(picked(1)).toBe("true");
  expect(submit()!.disabled).toBe(false);
  await act(async () => submit()!.click());
  expect(answer).toHaveBeenCalledTimes(2);
  const receipt = row();
  render({ find: true });
  expect(row()).not.toBe(receipt);
  expect(submit()).toBeNull();
  expect(row()!.querySelectorAll('[aria-pressed="true"]')).toHaveLength(2);
  render({ answered: true });
  expect(row()!.querySelector('[aria-pressed="true"]')).toBeNull();
});

it.each(["resolve", "reject"])(
  "discards an offscreen answer and ignores a late %s after the card is replaced",
  async (result) => {
    const notify = vi.spyOn(toast, "error");
    const request = sendThenUnmount();
    render({ answered: true });
    render();
    scroll(0);
    expect(picked(1)).toBe("false");
    select(0);
    await act(async () => {
      if (result === "resolve") request.resolve();
      else request.reject(new Error("offline"));
    });
    expect(picked(0)).toBe("true");
    expect(choice(0).disabled).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  },
);

it.each([
  { thread: "other" },
  { run: "other" },
  { me: "other" },
  { account: "other" },
  { space: "other" },
  { bot: "other" },
  { allowed: false },
  { second: "Replacement?" },
])("forgets the previous selection when the same message id changes scope (%o)", (other) => {
  render();
  select(1);
  render(other);
  expect(picked(1)).toBe("false");
  render();
  expect(picked(1)).toBe("false");
});

it("does not share a draft or its failure with a new session of the same chat", async () => {
  const notify = vi.spyOn(toast, "error");
  render();
  const request = startAnswer();
  act(() => root.render(null));
  render();
  expect(picked(1)).toBe("false");
  select(0);
  await act(async () => request.reject(new Error("First session failed")));
  expect(picked(0)).toBe("true");
  expect(notify).not.toHaveBeenCalled();
});
