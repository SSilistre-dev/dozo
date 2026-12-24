// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { Bot, ChatAlert } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/query/rpc";
import { useBrowserNotifications } from "./use-browser-notifications";

// What this computer shows is what the server's alerts say (dozo-quiet-alerts.ts): the open
// chat's news too, and without sound where quiet hours let an alert through silently.

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static shown: FakeNotification[] = [];
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    FakeNotification.shown.push(this);
  }
  close() {}
}

let push: (alert: ChatAlert) => void;
let focused: boolean;
let root: Root;

const rpc = {
  notifications: {
    subscribe: async () => {
      const queue: ChatAlert[] = [];
      let wake = deferred();
      push = (alert) => {
        queue.push(alert);
        wake.resolve();
      };
      return (async function* () {
        while (true) {
          const next = queue.shift();
          if (next) yield { type: "alert", alert: next };
          else {
            wake = deferred();
            await wake.promise;
          }
        }
      })();
    },
  },
} as unknown as Pick<RpcClient, "notifications">;

const bots = [{ id: "bot-b", name: "Scout", threadId: "thread-b", notifyOnFinish: true } as Bot];

function Harness({ notificationSounds }: { notificationSounds?: boolean }) {
  useBrowserNotifications(
    [],
    { current: bots },
    {
      rpc,
      activeBotId: { current: "bot-b" },
      activeGroupId: { current: undefined },
      openChat: () => undefined,
      notificationSounds,
      meId: "user-1",
    },
  );
  return null;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

async function send(alert: Partial<ChatAlert>) {
  push({
    kind: "completion",
    title: "Scout finished",
    body: "The report is ready.",
    spaceId: "space-1",
    botId: "bot-b",
    threadId: "thread-b",
    ...alert,
  });
  await flush();
}

const shown = () => FakeNotification.shown.map((n) => [n.options.tag, n.options.silent]);

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Notification", FakeNotification);
  FakeNotification.shown = [];
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("announces the open chat's news from the server's alert, only while it is not in view", async () => {
  act(() => root.render(<Harness />));
  await flush();
  await send({});
  expect(shown()).toEqual([]);
  focused = false;
  await send({});
  expect(shown()).toEqual([["thread-b:completion", undefined]]);
});

it("shows an alert the server marks silent without sound, in a browser and on the desktop", async () => {
  focused = false;
  act(() => root.render(<Harness notificationSounds />));
  await flush();
  await send({ kind: "help", silent: true });
  vi.stubGlobal("rakazoDesktop", {});
  await send({ kind: "failure", silent: true });
  await send({ kind: "failure" });
  expect(shown().map(([, silent]) => silent)).toEqual([true, true, false]);
});
