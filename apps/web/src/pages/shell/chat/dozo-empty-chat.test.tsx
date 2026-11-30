// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadMessage } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act, useCallback, useMemo, useRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../../../lib/query/rpc";
import { Transcript } from "./transcript";

vi.mock("./message-view", () => ({
  MessageView: ({ message }: { message: { id: string } }) => (
    <div data-testid={`message-${message.id}`} />
  ),
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  HTMLElement.prototype.scrollTo = () => undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const message = (id: string): ThreadMessage => ({
  id,
  threadId: "thread",
  seq: 1,
  role: "user",
  createdAt: "2026-11-29T12:00:00.000Z",
  blocks: [{ kind: "text", text: "Hello" }],
});

function Host({ messages, loaded = true }: { messages: ThreadMessage[]; loaded?: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const artifactTarget = useMemo(() => ({ botId: "bot" }), []);
  const none = useMemo(() => new Set<string>(), []);
  const nothing = useCallback(() => undefined, []);
  const resolved = useCallback(async () => undefined, []);
  return (
    <Transcript
      dozoLoaded={loaded}
      rpc={rpc}
      scrollRef={scrollRef}
      scrollRequest={null}
      onScrollRequestHandled={nothing}
      followRequest={0}
      artifactTarget={artifactTarget}
      transcript={{ messages, folded: new Map(), markerOf: new Map(), mergedInto: new Map() }}
      showToolActivity={false}
      olderCursor={null}
      unreadAfterSeq={null}
      loadingOlder={false}
      answerableAskIds={none}
      dismissableAskIds={none}
      running={false}
      workingBots={[]}
      onLoadOlder={nothing}
      onOpenBot={nothing}
      onAnswer={resolved}
      onReply={nothing}
      onMarkUnread={nothing}
      onQuote={nothing}
      onReact={resolved}
      onJumpToMessage={nothing}
      onOpenPeerMessages={nothing}
      peerBot={nothing}
      onRefresh={resolved}
      onBotChanged={resolved}
      onAddRoutine={nothing}
      voiceReady={false}
      speakingMessageId={null}
      callHoldsSpeaker={false}
      onSpeak={nothing}
      onOpenComputer={nothing}
      onReleaseComputer={resolved}
    />
  );
}

const dragon = () => container.querySelector(".dozo-dragon-asleep");

it("shows the sleeping dragon in a chat with no messages yet, behind the transcript", async () => {
  act(() => root.render(<Host messages={[]} />));
  await vi.waitFor(() => expect(dragon()).not.toBeNull());
  expect(dragon()?.getAttribute("aria-hidden")).toBe("true");
  // Beside the scrolling list, not in it, so nothing in the list moves for it.
  expect(container.querySelector('[data-testid="transcript"] .dozo-dragon-asleep')).toBeNull();
});

it("is gone once the chat has a message", async () => {
  act(() => root.render(<Host messages={[]} />));
  await vi.waitFor(() => expect(dragon()).not.toBeNull());
  act(() => root.render(<Host messages={[message("first")]} />));
  expect(container.querySelector('[data-testid="message-first"]')).not.toBeNull();
  expect(dragon()).toBeNull();
});

it("never shows while the chat's snapshot is on its way, though the list is empty", async () => {
  act(() => root.render(<Host messages={[]} loaded={false} />));
  await act(async () => undefined);
  expect(dragon()).toBeNull();
  // Once it has arrived with no messages, the chat is empty.
  act(() => root.render(<Host messages={[]} />));
  await vi.waitFor(() => expect(dragon()).not.toBeNull());
});

it("never shows for a chat whose history arrives with its snapshot", async () => {
  act(() => root.render(<Host messages={[]} loaded={false} />));
  await act(async () => undefined);
  act(() => root.render(<Host messages={[message("first")]} />));
  await act(async () => undefined);
  expect(dragon()).toBeNull();
});

it("never shows in a chat that has messages", async () => {
  act(() => root.render(<Host messages={[message("first")]} />));
  await act(async () => undefined);
  expect(dragon()).toBeNull();
});

it("loads after the first paint: the transcript reaches it only through the lazy surfaces", () => {
  const surfaces = readFileSync(
    join(import.meta.dirname, "../../../lib/dozo-lazy-components.ts"),
    "utf8",
  );
  expect(surfaces).toContain('import("../components/dozo-dragon-asleep")');
  expect(surfaces).not.toMatch(/^import [^;]*dozo-dragon-asleep";$/m);
});
