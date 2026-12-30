// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDozoOpenChat } from "../../lib/dozo-open-chat";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { DashboardPage } from "./Dashboard";

const api = vi.hoisted(() => ({
  dashboard: { list: vi.fn(), dismiss: vi.fn() },
  notifications: { subscribe: vi.fn() },
  threads: { messages: vi.fn(), answer: vi.fn(), answerToolQuestion: vi.fn() },
  onboarding: { choose: vi.fn(), dismissFocus: vi.fn() },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("../../components/WindowChrome", () => ({ WindowChrome: () => null }));

const card = {
  id: "card",
  messageId: "message",
  seq: 9,
  blockIndex: 1,
  botId: "bot",
  botName: "Bot",
  botAvatarColor: "blue",
  groupId: null,
  groupName: null,
  threadId: "main",
  runId: "run",
  runStatus: "waiting",
  trigger: null,
  createdAt: "2026-01-01T00:00:00Z",
  status: "pending",
  title: "Pick a city",
  canAnswer: true,
  kind: "ask",
  block: {
    kind: "ask",
    status: "pending",
    text: "Which city?",
    actions: [
      { id: "one", label: "Istanbul" },
      { id: "two", label: "Paris" },
    ],
  },
};
const extra = { ...card, threadId: "extra", chatId: "extra" };
const target = { chatBotId: "bot", chatId: "extra" };
let host: HTMLElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  notifyManager.setNotifyFunction((notify) => act(notify));
  i18n.loadAndActivate({ locale: "en", messages: {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(host);
  // The dashboard can open directly after leaving a different conversation with the same bot.
  setDozoOpenChat({ botId: "bot", chatId: "previous" });
  api.notifications.subscribe.mockReturnValue(
    (async function* () {
      await new Promise(() => {});
    })(),
  );
  api.threads.messages.mockResolvedValue({ messages: [], olderCursor: 3 });
  api.threads.answer.mockResolvedValue({});
  api.threads.answerToolQuestion.mockResolvedValue({});
  api.dashboard.dismiss.mockResolvedValue({ ok: true, status: "dismissed" });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  notifyManager.setNotifyFunction((notify) => notify());
  host.remove();
  setDozoOpenChat(null);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function open(items: object[]) {
  api.dashboard.list.mockResolvedValue({ items, pendingCount: items.length, bots: [] });
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <MemoryRouter initialEntries={["/app/dashboard"]}>
          <DashboardPage />
        </MemoryRouter>
      </I18nProvider>,
    ),
  );
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="dashboard-item-card"]')).toBeTruthy(),
  );
}

function button(label: string) {
  return [...host.querySelectorAll("button")].find((el) => el.textContent?.includes(label));
}

async function click(label: string) {
  await vi.waitFor(() => expect(button(label)).toBeDefined());
  await act(async () => button(label)!.click());
}

it("opens an extra chat from the queue, pages its history and answers its own message", async () => {
  await open([card, { ...extra, id: "second", messageId: "question" }]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="dashboard-item-second"]')!.click(),
  );
  expect(host.querySelector('a[aria-label="Open chat"]')?.getAttribute("href")).toBe(
    "/app/bot?chat=extra",
  );
  await click("Load earlier messages");
  expect(api.threads.messages.mock.calls.map(([input]) => input)).toContainEqual({
    ...target,
    around: { messageId: "question" },
  });
  expect(api.threads.messages.mock.calls.at(-1)?.[0]).toEqual({ ...target, before: 3 });
  await click("Istanbul");
  expect(api.threads.answer).toHaveBeenCalledExactlyOnceWith({
    ...target,
    runId: "run",
    messageId: "question",
    answer: "one",
  });
});

it("does not load context or offer actions for a conflicting chat address", async () => {
  await open([{ ...extra, chatId: "other" }]);
  expect(host.querySelector('[data-testid="dashboard-active-card"]')).toBeNull();
  expect(host.querySelector('a[aria-label="Open chat"]')).toBeNull();
  expect(button("Dismiss")).toBeUndefined();
  expect(api.threads.messages).not.toHaveBeenCalled();
});

it.each([
  { item: extra, address: target },
  { item: card, address: { botId: "bot" } },
  { item: { ...card, groupId: "group", threadId: "team" }, address: { groupId: "group" } },
])("answers tool questions in the card's chat ($item.threadId)", async ({ item, address }) => {
  const block = {
    kind: "tool_question",
    status: "pending",
    expiresAt: "2099-01-01T00:00:00Z",
    question: { source: "Example", message: "Continue?", fields: [] },
  };
  await open([{ ...item, kind: block.kind, block }]);
  await click("Decline");
  await vi.waitFor(() =>
    expect(api.threads.answerToolQuestion).toHaveBeenCalledExactlyOnceWith({
      ...address,
      messageId: "message",
      action: "decline",
    }),
  );
});

it("allows only message-specific dismissal for a bot-only choice in an extra chat", async () => {
  const block = {
    kind: "choice",
    question: "Which city?",
    options: [{ id: "city", letter: "A", label: "Istanbul" }],
  };
  await open([{ ...extra, kind: block.kind, block }]);
  await vi.waitFor(() => expect(button("Istanbul")?.disabled).toBe(true));
  await click("Dismiss");
  expect(api.dashboard.dismiss).toHaveBeenCalledExactlyOnceWith({
    messageId: "message",
    blockIndex: 1,
  });
  expect(api.onboarding.choose).not.toHaveBeenCalled();
  expect(api.onboarding.dismissFocus).not.toHaveBeenCalled();
});
