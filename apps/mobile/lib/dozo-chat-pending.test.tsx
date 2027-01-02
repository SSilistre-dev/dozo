// @vitest-environment ctrl-dom
import "./dozo-chat-native.test-support";
import { deferred } from "@rakazo/core/test-async";
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearUnsentSends, useThreadFeedback } from "./thread/send/thread-feedback";
import { useThreadSend } from "./thread/send/thread-send";
import { prepareUnsentSends } from "./thread/send/unsent-sends";

const state = vi.hoisted(() => ({
  generation: 1,
  server: "https://one.example.test",
  space: "a",
  bot: "bot",
  rpc: vi.fn(async (..._args: unknown[]) => ({ seq: 1 })),
  verify: vi.fn(async () => {}),
  save: vi.fn(),
  admit: vi.fn(() => true),
}));
vi.mock("./native/haptics", () => ({ hapticImpact: () => {}, hapticSuccess: () => {} }));
vi.mock("./api/api", () => ({
  currentApiBase: () => state.server,
  selectedSpaceId: () => state.space,
  captureApiRequestContext: async () => ({ headers: {}, apiBase: state.server }),
  isServerReachable: () => true,
  passwordChangeInFlight: () => false,
  rpc: state.rpc,
}));
vi.mock("./api/session", () => ({
  registerSessionDiskCache: () => {},
  currentSessionGeneration: () => state.generation,
  loadSessionToken: async () => "dummy",
  loadVerifiedScope: async () => {
    const scope = {
      apiBase: state.server,
      userId: "user",
      spaceId: state.space,
      selectionId: state.space,
    };
    await state.verify();
    return scope;
  },
}));
vi.mock("./inbox/saved-chats", () => ({ currentSavedChatsScope: () => null }));
vi.mock("./artifacts/artifact-cache-session", () => ({
  artifactCacheSession: async () => "namespace",
}));
vi.mock("./artifacts/artifact-upload", () => ({}));
vi.mock("./personal-calendar/device-calendar-key", () => ({
  foregroundCalendarDeviceKey: () => undefined,
}));
vi.mock("./i18n/i18n", () => ({ dateLocaleForUi: () => "en" }));
vi.mock("./notifications/focus-prompt", () => ({ cancelFocusPrompt: () => {} }));
vi.mock("./notifications/live-notifications", () => ({ resumeLiveNotifications: async () => {} }));
vi.mock("./notifications/work-activity", () => ({ startWorkActivity: () => {} }));
vi.mock("./pages/page-runtime", () => ({ loadPageRuntime: async () => "" }));
vi.mock("./thread/send/outbox-disk", () => ({
  outboxDisk: {
    admit: state.admit,
    hydrate: async () => {},
    forget: () => {},
    load: () => [],
    save: state.save,
    clear: () => {},
  },
}));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { server: "https://one.example.test", space: "a", bot: "bot" });
  state.generation++;
  vi.clearAllMocks();
  clearUnsentSends();
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const text = "An unsent draft";
async function attempt(mode: string) {
  const root = createRoot(document.createElement("div"));
  let sender!: ReturnType<typeof useThreadSend>;
  let draft = text;
  function View() {
    const activeBotId = useRef(state.bot);
    activeBotId.current = state.bot;
    const chatId = mode === "stale" ? undefined : "extra";
    const threadKey = chatId ?? state.bot;
    const feedback = useThreadFeedback(threadKey, () => "nonce");
    sender = useThreadSend({
      botId: state.bot,
      chatId,
      threadKey,
      readOnly: false,
      history: {
        snapRef: { current: { botId: state.bot, threadId: threadKey, messages: [] } },
        pinnedAroundRef: { current: null },
        jumpScrollTarget: { current: null },
      },
      scroll: { follow: () => {}, behavior: { current: { onOwnSend: () => {} } } },
      feedback,
      attachments: {
        pendingAttachments: [],
        setPendingAttachments: () => {},
        setAttachmentNotice: () => {},
        importingShare: { current: false },
      },
      mentionBotsRef: { current: [] },
      activeBotId,
      activeGroupId: { current: undefined },
      isCurrentTarget: (botId?: string) => activeBotId.current === botId,
      refresh: async () => {},
      showLatest: () => {},
      markCaughtUp: () => {},
      openBotChat: () => {},
      shownThreadIdRef: { current: threadKey },
    } as never);
    return null;
  }
  try {
    await act(async () => root.render(createElement(View)));
    sender.composerRef.current = {
      snapshot: () => ({
        promptText: draft,
        mentions: [],
        skills: [],
        replyQuotes: [],
        attachmentIds: [],
      }),
      reset: () => {
        draft = "";
      },
    } as never;
    if (mode === "fast" || mode === "stale") {
      await act(async () => prepareUnsentSends());
      const send = sender.send;
      if (mode === "stale") {
        state.bot = "another";
        await act(async () => root.render(createElement(View)));
      }
      await act(async () => send());
    } else {
      const started = deferred<void>(),
        permit = deferred<void>();
      state.verify.mockImplementationOnce(() => {
        started.resolve();
        return permit.promise;
      });
      await act(async () => {
        const pending = sender.send();
        await started.promise;
        if (mode === "space") state.space = "b";
        if (mode === "server") {
          state.server = "https://two.example.test";
          state.generation++;
        }
        if (mode === "session") state.generation++;
        if (mode === "draft") draft = "edited";

        permit.resolve();
        await pending;
      });
    }
    return draft;
  } finally {
    await act(async () => root.unmount());
  }
}
it.each(["fast", "async"])("delivers the %s send in its extra chat", async (mode) => {
  expect(await attempt(mode)).toBe("");
  expect(state.rpc).toHaveBeenCalledWith(
    "threads/send",
    expect.objectContaining({ chatBotId: "bot", chatId: "extra", text }),
    expect.objectContaining({
      requestContext: { apiBase: state.server, headers: { "x-rakazo-space-id": "a" } },
    }),
  );
});
it.each(["server", "session", "space", "draft", "stale"])(
  "preserves a draft after a change to %s",
  async (mode) => {
    const draft = await attempt(mode);
    expect(state.rpc.mock.calls).toEqual([]);
    expect(state.admit).not.toHaveBeenCalled();
    expect(draft).toBe(mode === "draft" ? "edited" : text);
  },
);
