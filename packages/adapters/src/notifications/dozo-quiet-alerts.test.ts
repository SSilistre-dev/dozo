import type { BackgroundJob, JobPublisher } from "@rakazo/adapter-kit";
import type { ChatAlert } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dozoHeldAlertHandler, dozoQuietChatAlerts } from "./dozo-quiet-alerts.js";

// Monday 23:00 UTC, inside a 22:00-07:00 range on every day.
const NIGHT = new Date("2027-01-04T23:00:00Z");
const MORNING = new Date("2027-01-05T07:00:00Z");

const alert: ChatAlert = {
  kind: "help",
  title: "Scout needs an answer",
  body: "Which file?",
  spaceId: "space-1",
  botId: "bot-1",
  threadId: "thread-1",
};

/** An account with night quiet hours and the given choice, or whose hours cannot be read. */
function prismaWith(notifications: "wait" | "silent" | Error) {
  return {
    $queryRaw: async () => {
      if (notifications instanceof Error) throw notifications;
      return [
        {
          startMinute: 22 * 60,
          endMinute: 7 * 60,
          rangeStarts: [22 * 60],
          rangeEnds: [7 * 60],
          rangeDays: [0b1111111],
          notifications,
        },
      ];
    },
    user: { findUnique: async () => ({ timezone: "UTC" }) },
  } as unknown as PrismaClient;
}

function setup(notifications: "wait" | "silent" | Error, withJobs = true) {
  const published: Array<[string, ChatAlert]> = [];
  const enqueued: BackgroundJob[] = [];
  const jobs = {
    enqueue: async (job: BackgroundJob) => void enqueued.push(job),
  } as unknown as JobPublisher;
  const events = dozoQuietChatAlerts(
    prismaWith(notifications),
    {
      publishChatAlert: async (userId: string, sent: ChatAlert) =>
        void published.push([userId, sent]),
    } as ThreadEvents,
    () => (withJobs ? jobs : undefined),
  );
  return { events, published, enqueued };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: NIGHT }));
afterEach(() => vi.useRealTimers());

describe("dozoQuietChatAlerts", () => {
  it("holds an alert until quiet hours end, one per chat and kind", async () => {
    const { events, published, enqueued } = setup("wait");
    await events.publishChatAlert?.("user-1", alert);
    expect(published).toEqual([]);
    expect(enqueued).toEqual([
      {
        name: "alert.held",
        payload: { userId: "user-1", alert },
        availableAt: MORNING,
        replaceKey: "alert.held:user-1:thread-1:help",
      },
    ]);
  });

  it("shows it silently when the account chose so, or before jobs are there to hold it", async () => {
    for (const { events, published } of [setup("silent"), setup("wait", false)]) {
      await events.publishChatAlert?.("user-1", alert);
      expect(published).toEqual([["user-1", { ...alert, silent: true }]]);
    }
  });

  it("shows it as it is outside quiet hours, or when they cannot be read", async () => {
    const outside = setup("wait");
    vi.setSystemTime(MORNING);
    await outside.events.publishChatAlert?.("user-1", alert);
    const unread = setup(new Error("database down"));
    await unread.events.publishChatAlert?.("user-1", alert);
    expect([...outside.published, ...unread.published]).toEqual([
      ["user-1", alert],
      ["user-1", alert],
    ]);
    expect(outside.enqueued).toEqual([]);
  });

  it("leaves events that publish no alerts as they are", () => {
    const events = {} as ThreadEvents;
    expect(dozoQuietChatAlerts(prismaWith("wait"), events, () => undefined)).toBe(events);
  });
});

it("shows a held alert through the events, which check quiet hours again", async () => {
  vi.setSystemTime(MORNING);
  const { events, published } = setup("wait");
  await dozoHeldAlertHandler({ events })({ userId: "user-1", alert });
  expect(published).toEqual([["user-1", alert]]);
});
