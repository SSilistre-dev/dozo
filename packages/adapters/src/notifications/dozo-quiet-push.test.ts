import type { BackgroundJob, JobPublisher, NotificationMessage } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DozoExpoPushProvider, dozoHeldPushHandler, dozoQuietPush } from "./dozo-quiet-push.js";
import { MemoryPushTokenStore } from "./push-token-store.test-support.js";

// Monday 23:00 UTC, inside a 22:00-07:00 range on every day.
const NIGHT = new Date("2027-01-04T23:00:00Z");
const MORNING = new Date("2027-01-05T07:00:00Z");
const NIGHT_RANGE = { startMinute: 22 * 60, endMinute: 7 * 60, days: 0b1111111 };

const context = {
  operationId: "notify",
  traceId: "bot-1",
  spaceId: "space-1",
  userId: "user-1",
  signal: new AbortController().signal,
};
const question: NotificationMessage = {
  kind: "help",
  title: "Bot",
  body: "Which file?",
  botId: "bot-1",
  threadId: "thread-1",
  badge: 3,
};

/** The two reads the provider makes: the quiet-hours row and the account's timezone. */
function prismaWith(notifications: "wait" | "silent" | null, ranges = [NIGHT_RANGE]) {
  const row = {
    startMinute: ranges[0]?.startMinute ?? null,
    endMinute: ranges[0]?.endMinute ?? null,
    rangeStarts: ranges.map((range) => range.startMinute),
    rangeEnds: ranges.map((range) => range.endMinute),
    rangeDays: ranges.map((range) => range.days),
    notifications,
  };
  return {
    $queryRaw: async () => [row],
    user: { findUnique: async () => ({ timezone: "UTC" }) },
  } as unknown as PrismaClient;
}

async function provider(prisma: PrismaClient) {
  const tokens = new MemoryPushTokenStore();
  await tokens.save("user-1", "ExponentPushToken[a]");
  const enqueued: BackgroundJob[] = [];
  const jobs = {
    enqueue: async (job: BackgroundJob) => void enqueued.push(job),
  } as unknown as JobPublisher;
  const push = new DozoExpoPushProvider(prisma, tokens, {
    jobs,
    notificationSounds: async () => true,
  });
  return { push, enqueued };
}

function stubExpo() {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data: { status: "ok" } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: NIGHT }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("dozoQuietPush", () => {
  it("says what a push does now, and nothing outside quiet hours", () => {
    const quiet = { ranges: [NIGHT_RANGE], notifications: "silent" as const };
    expect(dozoQuietPush(quiet, "UTC", NIGHT)).toEqual({ mode: "silent", until: MORNING });
    expect(dozoQuietPush(quiet, "UTC", MORNING)).toBeNull();
    expect(dozoQuietPush({ ranges: [], notifications: "wait" }, "UTC", NIGHT)).toBeNull();
  });
});

describe("DozoExpoPushProvider", () => {
  it("holds a push until quiet hours end, without its badge, and sends nothing now", async () => {
    const sent = stubExpo();
    const { push, enqueued } = await provider(prismaWith(null));
    // What only this process can answer stays out of the job.
    const live = { alertPublishedAt: Promise.resolve(null), skipPhonePush: async () => false };
    await expect(push.deliver({ ...question, ...live }, context)).resolves.toBe("delivered");
    expect(sent()).toEqual([]);
    const { badge: _badge, ...held } = question;
    expect(enqueued).toEqual([
      {
        name: "push.held",
        payload: { userId: "user-1", spaceId: "space-1", message: held },
        availableAt: MORNING,
        replaceKey: "push.held:user-1:thread-1:help",
      },
    ]);
  });

  it("sends at once without sound when the account chose silent", async () => {
    const sent = stubExpo();
    const { push, enqueued } = await provider(prismaWith("silent"));
    await push.deliver(question, context);
    expect(enqueued).toEqual([]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).not.toHaveProperty("sound");
  });

  it("holds nothing for an account without a device", async () => {
    stubExpo();
    const enqueued: BackgroundJob[] = [];
    const push = new DozoExpoPushProvider(prismaWith("wait"), new MemoryPushTokenStore(), {
      jobs: {
        enqueue: async (job: BackgroundJob) => void enqueued.push(job),
      } as unknown as JobPublisher,
    });
    await expect(push.deliver(question, context)).resolves.toBe("undeliverable");
    expect(enqueued).toEqual([]);
  });

  it("sends as if there were no quiet hours when they cannot be read", async () => {
    const sent = stubExpo();
    const broken = {
      $queryRaw: async () => {
        throw new Error("database down");
      },
      user: { findUnique: async () => null },
    } as unknown as PrismaClient;
    const { push, enqueued } = await provider(broken);
    await push.deliver(question, context);
    expect(enqueued).toEqual([]);
    expect(sent()).toEqual([expect.objectContaining({ sound: "default" })]);
  });

  it("sends at once without jobs, and without sound unless the server turns it on", async () => {
    vi.setSystemTime(MORNING);
    const sent = stubExpo();
    const tokens = new MemoryPushTokenStore();
    await tokens.save("user-1", "ExponentPushToken[a]");
    const noZone = { ...prismaWith("wait"), user: { findUnique: async () => null } };
    const push = new DozoExpoPushProvider(noZone as unknown as PrismaClient, tokens);
    await expect(push.deliver(question, context)).resolves.toBe("delivered");
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).not.toHaveProperty("sound");
    await dozoHeldPushHandler({})({ userId: "user-1", spaceId: "space-1", message: question });
    expect(sent()).toHaveLength(1);
  });

  it("sends a held push when its job runs after quiet hours, with sound as before", async () => {
    vi.setSystemTime(MORNING);
    const sent = stubExpo();
    const { push, enqueued } = await provider(prismaWith("wait"));
    await dozoHeldPushHandler({ notifications: push })({
      userId: "user-1",
      spaceId: "space-1",
      message: question,
    });
    expect(enqueued).toEqual([]);
    expect(sent()).toEqual([expect.objectContaining({ body: "Which file?", sound: "default" })]);
  });
});
