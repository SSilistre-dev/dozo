// @vitest-environment jsdom

// The composer's send as the brand rules ("queued sends") change it: Enter while the previous
// message is still on its way is taken, and the message goes out by itself once the one ahead was
// accepted, in the order typed, exactly once, with its own files, reply and mentions.

import { i18n } from "@lingui/core";
import type { Bot, ComputerStatus, ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { deferred, flush as flushTimer } from "@rakazo/core/test-async";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { composerHoldsUnsavedWork } from "../../../lib/composer/composer-draft";
import { isSendStopped } from "../../../lib/composer/dozo-send-line";
import { uploadArtifactFile } from "../../../lib/pages/artifact-open";
import { createPageSession } from "../../../lib/pages/pages";
import { spaceQueries } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { usePointAsk } from "../point-ask/use-point-ask";
import { useComposerActions } from "./use-composer-actions";

vi.mock("../../../lib/query/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/query/rpc")>()),
  rpcForSpace: () => rpc,
  createSpaceRpc: () => rpc,
}));
vi.mock("../../../lib/composer/prepare-image", () => ({
  canPrepareImage: () => false,
  prepareImage: async (file: File) => file,
}));
vi.mock("../../../lib/pages/artifact-open", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/pages/artifact-open")>()),
  uploadArtifactFile: vi.fn(),
}));

type Sent = { text?: string; botId?: string; groupId?: string; sideThreadId?: string } & Record<
  string,
  unknown
>;
const rpc = {
  threads: { send: vi.fn<(input: Sent) => Promise<unknown>>(), get: vi.fn() },
  artifacts: { remove: vi.fn() },
};
const ref = <T,>(current: T) => ({ current });
const activeBotId = ref<string | undefined>("bot-1");
const activeGroupId = ref<string | undefined>(undefined);
const botsRef = ref<Bot[]>([]);
const stable = {
  terminalRunReceipts: ref(new Set<string>()),
  computerRef: ref<ComputerStatus | null>(null),
  refreshThreadRef: ref(async () => ({}) as ThreadSnapshot),
  refreshGroupThreadRef: ref(async () => ({}) as ThreadSnapshot),
  pageSession: createPageSession(),
  navigate: vi.fn(),
};
let sideThreadId: string | undefined;
let latest: ReturnType<typeof useComposerActions>;
let root: ReturnType<typeof createQueryRoot>;

function Harness() {
  const groupId = activeGroupId.current;
  const activeId = activeBotId.current ?? "bot-1";
  latest = useComposerActions({
    ...stable,
    sideThreadId,
    pointAsk: usePointAsk({ bots: [], activeBotId: activeId, navigate: stable.navigate, me: null }),
    rpc: rpc as unknown as ReturnType<typeof createSpaceRpc>,
    queries: spaceQueries(null, null),
    spaceId: null,
    activeId,
    inGroup: Boolean(groupId),
    groupId,
    activeBotId,
    activeGroupId,
    botsRef,
    bootstrapMe: null,
    activeSnapshot: {
      botId: groupId ? undefined : activeId,
      threadId: `thread-of-${groupId ?? activeId}`,
      messages: [],
    } as unknown as ThreadSnapshot,
    refreshBots: async () => undefined,
    updateSnapshot: () => undefined,
    commitComputer: () => undefined,
    clearReadBoundary: () => undefined,
    flushPendingBrowserNotifications: () => undefined,
  } as Parameters<typeof useComposerActions>[0]);
  return null;
}

function openChat(chat: { botId?: string; groupId?: string }) {
  activeBotId.current = chat.groupId ? undefined : chat.botId;
  activeGroupId.current = chat.groupId;
  act(() => root.render(<Harness />));
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await flushTimer();
  });
}

/** Each send to the server waits until the test answers it. */
function heldServer() {
  const answers: ReturnType<typeof deferred<unknown>>[] = [];
  rpc.threads.send.mockImplementation(() => {
    const answer = deferred<unknown>();
    answers.push(answer);
    return answer.promise;
  });
  return answers;
}

/** Presses Enter: the hook's send, left running. */
function enter(text: string, mentions: Parameters<typeof latest.sendMessage>[1] = []) {
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage(text, mentions, `nonce-${text}`);
  });
  // A stopped send rejects; the composer catches it.
  sent.catch(() => undefined);
  return sent;
}

const message = (id: string) =>
  ({ id, threadId: "thread-of-bot-1", role: "bot", blocks: [] }) as unknown as ThreadMessage;
const pick = (name: string) => {
  const file = new File([name], name, { type: "application/pdf" });
  act(() => void latest.onAttachmentPick([file]));
  return file;
};
const sentTexts = () => rpc.threads.send.mock.calls.map(([input]) => input.text);
const shownTexts = () =>
  (latest.transcriptProps.transcript?.messages ?? []).flatMap((shown) =>
    shown.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
  );

beforeEach(() => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:local");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  rpc.threads.send.mockReset();
  vi.mocked(uploadArtifactFile).mockReset();
  vi.mocked(uploadArtifactFile).mockImplementation(async (_target, file) => ({
    id: `artifact-${(file as File).name}`,
  }));
  sideThreadId = undefined;
  activeBotId.current = "bot-1";
  activeGroupId.current = undefined;
  root = createQueryRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("takes messages typed while the first is on its way and sends them after it, in order, once each", async () => {
  const server = heldServer();
  const first = enter("one");
  const second = enter("two");
  const third = enter("three");
  await flush();

  // All three show in the chat at once, in the order typed; only the first went out.
  expect(shownTexts()).toEqual(["one", "two", "three"]);
  expect(sentTexts()).toEqual(["one"]);

  server[0]!.resolve({ seq: 0 });
  await flush();
  expect(sentTexts()).toEqual(["one", "two"]);
  server[1]!.resolve({ seq: 1 });
  await flush();
  server[2]!.resolve({ seq: 2 });
  await flush();

  expect(sentTexts()).toEqual(["one", "two", "three"]);
  await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true]);
  expect(latest.sending).toBe(false);
});

it("sends each message with its own files, reply and mentions", async () => {
  const server = heldServer();
  const reply = message("m-1");
  const firstFile = pick("first.pdf");
  act(() => latest.replyToMessage(reply));
  enter("one");
  await flush();
  // The reply and the file left the composer with the first message.
  expect(latest.replyTarget).toBeNull();
  expect(latest.activePendingAttachments).toEqual([]);

  pick("second.pdf");
  const bot = { kind: "bot" as const, id: "bot-2", name: "Scout" };
  enter("two @Scout", [bot]);
  await flush();
  server[0]!.resolve({ seq: 0 });
  await flush();
  server[1]!.resolve({ seq: 1 });
  await flush();

  const [one, two] = rpc.threads.send.mock.calls.map(([input]) => input);
  expect(one).toMatchObject({ artifactIds: ["artifact-first.pdf"], replyToMessageId: "m-1" });
  expect(one?.mentions).toBeUndefined();
  expect(two).toMatchObject({ artifactIds: ["artifact-second.pdf"] });
  expect(two?.replyToMessageId).toBeUndefined();
  expect(two?.mentions).toEqual([expect.objectContaining({ id: "bot-2" })]);
  expect(firstFile.name).toBe("first.pdf");
  expect(latest.replyTarget).toBeNull();
});

it("sends nothing behind a message that failed, and gives back their files and reply", async () => {
  const server = heldServer();
  const reply = message("m-1");
  act(() => latest.replyToMessage(reply));
  pick("first.pdf");
  const first = enter("one");
  pick("second.pdf");
  const second = enter("two");
  const third = enter("three");
  await flush();

  server[0]!.reject(new Error("The server is unreachable"));
  await flush();

  expect(sentTexts()).toEqual(["one"]);
  await expect(first).resolves.toBe(false);
  await expect(second).rejects.toSatisfy(isSendStopped);
  await expect(third).rejects.toSatisfy(isSendStopped);
  // The failure is said once, as the first message's own; no bubble is left saying "sending".
  expect(latest.sendError).toBe("The server is unreachable");
  expect(shownTexts()).toEqual([]);
  expect(latest.activePendingAttachments.map((pending) => pending.file.name)).toEqual([
    "first.pdf",
    "second.pdf",
  ]);
  expect(latest.replyTarget).toBe(reply);
  expect(latest.sending).toBe(false);

  // What is sent next goes out at once.
  rpc.threads.send.mockResolvedValue({ seq: 0 });
  await act(async () => {
    expect(await latest.sendMessage("again", [], "nonce-again")).toBe(true);
  });
});

it("sends a message to the chat it was written in after the person opened another", async () => {
  const server = heldServer();
  enter("one");
  enter("two");
  openChat({ botId: "bot-2" });
  expect(latest.sending).toBe(false);

  server[0]!.resolve({ seq: 0 });
  await flush();
  server[1]!.resolve({ seq: 1 });
  await flush();

  expect(rpc.threads.send.mock.calls.map(([input]) => [input.text, input.botId])).toEqual([
    ["one", "bot-1"],
    ["two", "bot-1"],
  ]);
});

it("keeps a reload's warning up until the last waiting message was accepted", async () => {
  const server = heldServer();
  enter("one");
  enter("two");
  await flush();
  server[0]!.resolve({ seq: 0 });
  await flush();
  expect(composerHoldsUnsavedWork()).toBe(true);
  expect(latest.sending).toBe(true);
  server[1]!.resolve({ seq: 1 });
  await flush();
  expect(composerHoldsUnsavedWork()).toBe(false);
});

it.each([
  ["a group", { groupId: "group-1" }, { groupId: "group-1" }],
  ["a side thread", { botId: "bot-1", side: "side-1" }, { botId: "bot-1", sideThreadId: "side-1" }],
])("queues the same way in %s", async (_name, chat, target) => {
  sideThreadId = "side" in chat ? chat.side : undefined;
  openChat(chat);
  const server = heldServer();
  enter("one");
  enter("two");
  await flush();
  expect(sentTexts()).toEqual(["one"]);
  server[0]!.resolve({ seq: 0 });
  await flush();
  expect(rpc.threads.send.mock.calls.map(([input]) => input)).toEqual([
    expect.objectContaining({ text: "one", ...target }),
    expect.objectContaining({ text: "two", ...target }),
  ]);
});

it("gives each message only the excerpts picked for it", async () => {
  const server = heldServer();
  const quoted = message("m-1");
  act(() => latest.addQuote(quoted, "first excerpt"));
  enter("one");
  await flush();
  expect(latest.replyQuotes).toEqual([]);
  act(() => latest.addQuote(quoted, "second excerpt"));
  expect(latest.replyQuotes.map((quote) => quote.text)).toEqual(["second excerpt"]);
  enter("two");
  await flush();
  server[0]!.resolve({ seq: 0 });
  await flush();
  server[1]!.resolve({ seq: 1 });
  await flush();

  const quotes = rpc.threads.send.mock.calls.map(([input]) => JSON.stringify(input.replyQuotes));
  expect(quotes[0]).toContain("first excerpt");
  expect(quotes[0]).not.toContain("second excerpt");
  expect(quotes[1]).toContain("second excerpt");
  expect(quotes[1]).not.toContain("first excerpt");
  expect(latest.replyQuotes).toEqual([]);
});
