import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { dozoWaitingWorkRoutes } from "./dozo-waiting-work.js";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";

const fake = vi.hoisted(() => ({ approvals: vi.fn(), unread: vi.fn() }));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  dozoWaitingApprovals: fake.approvals,
  countUnreadInboxChats: fake.unread,
}));

describe("waiting work route", () => {
  it("returns the caller's approval cards and unread chats", async () => {
    const approvals = {
      count: 1,
      items: [
        {
          spaceId: "space-1",
          botId: "bot-1",
          groupId: null,
          threadId: "thread-1",
          chatId: null,
          runId: "run-1",
          botName: "Chef",
          title: "Review before send_email",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    fake.approvals.mockResolvedValue(approvals);
    fake.unread.mockResolvedValue(3);
    // The signed-in check reads the Space's pause.
    const prisma = { space: { findUnique: async () => null } };
    const ctx = createRouterContext({
      prisma,
      secrets: { load: vi.fn() },
      events: { notify: () => undefined, publishSpaceChange: () => undefined },
      env: {},
    } as unknown as RouterDeps);
    const actor = {
      userId: "ada",
      spaceId: "space-1",
      email: "ada@example.test",
      isDeploymentOwner: false,
    };
    const client = createRouterClient(dozoWaitingWorkRoutes(ctx), { context: { actor } });

    expect(await client.dozoWaitingWork.summary()).toEqual({ approvals, unreadChats: 3 });
    expect(fake.approvals).toHaveBeenCalledWith(prisma, actor);
    expect(fake.unread).toHaveBeenCalledWith(prisma, actor);
  });
});
