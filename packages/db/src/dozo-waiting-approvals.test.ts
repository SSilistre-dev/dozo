import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "./database/client.js";
import { dozoWaitingApprovals } from "./dozo-waiting-approvals.js";

// The card filtering over the SQL's candidates; the SQL itself is covered by the PostgreSQL test.

type Message = { id: string; blocks: unknown; createdAt: Date };

const APPROVE = [
  { id: "allow", label: "Allow once" },
  { id: "deny", label: "Deny" },
];
const approvalAsk = (effectId: string, text = "Review before send_email") => [
  { kind: "ask", approvalEffectId: effectId, text, status: "pending", actions: APPROVE },
];
const candidate = (messageId: string, effectIds: string[], chatId: string | null = null) => ({
  messageId,
  runId: `run-${messageId}`,
  spaceId: "space-1",
  botId: "bot-1",
  botName: "Chef",
  groupId: null,
  threadId: "thread-1",
  chatId,
  effectIds,
});

/** The SQL returns `candidates`; the client opens `messages` by id. */
function fakeDb(candidates: ReturnType<typeof candidate>[], messages: Message[]) {
  return {
    spaceMember: {
      findUnique: vi.fn(async () => ({ organizationId: "org-1", member: { role: "member" } })),
    },
    $queryRaw: vi.fn(async () => candidates),
    message: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        messages.filter((message) => where.id.in.includes(message.id)),
      ),
    },
  } as unknown as PrismaClient;
}

const actor = { userId: "ada", spaceId: "space-1" };
const createdAt = new Date("2026-01-01T00:00:00.000Z");

describe("approval cards waiting for a person", () => {
  it("is empty without candidates and reads no messages", async () => {
    const prisma = fakeDb([], []);
    expect(await dozoWaitingApprovals(prisma, actor)).toEqual({ count: 0, items: [] });
    expect(prisma.message.findMany).not.toHaveBeenCalled();
  });

  it("keeps only pending approval cards whose effect is still intended", async () => {
    const messages: Message[] = [
      { id: "no-ask", blocks: [{ kind: "text", text: "Done" }], createdAt },
      { id: "question", blocks: [{ kind: "ask", text: "Which day?" }], createdAt },
      {
        id: "not-approval",
        blocks: [
          {
            kind: "ask",
            approvalEffectId: "effect-1",
            text: "Pick",
            actions: [{ id: "a", label: "A" }],
          },
        ],
        createdAt,
      },
      { id: "other-effect", blocks: approvalAsk("effect-2"), createdAt },
      { id: "card", blocks: approvalAsk("effect-3", "Send the menu?"), createdAt },
    ];
    const prisma = fakeDb(
      [
        candidate("missing", ["effect-0"]),
        candidate("no-ask", ["effect-0"]),
        candidate("question", ["effect-0"]),
        candidate("not-approval", ["effect-1"]),
        candidate("other-effect", ["effect-9"]),
        candidate("card", ["effect-3"], "chat-1"),
      ],
      messages,
    );
    expect(await dozoWaitingApprovals(prisma, actor)).toEqual({
      count: 1,
      items: [
        {
          spaceId: "space-1",
          botId: "bot-1",
          groupId: null,
          threadId: "thread-1",
          chatId: "chat-1",
          runId: "run-card",
          botName: "Chef",
          title: "Send the menu?",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("counts every card and lists the newest twenty", async () => {
    const ids = Array.from({ length: 25 }, (_, index) => `card-${index}`);
    const prisma = fakeDb(
      ids.map((id) => candidate(id, [`effect-${id}`])),
      ids.map((id) => ({ id, blocks: approvalAsk(`effect-${id}`), createdAt })),
    );
    const waiting = await dozoWaitingApprovals(prisma, actor);
    expect(waiting.count).toBe(25);
    expect(waiting.items.map((item) => item.runId)).toEqual(
      ids.slice(0, 20).map((id) => `run-${id}`),
    );
  });
});
