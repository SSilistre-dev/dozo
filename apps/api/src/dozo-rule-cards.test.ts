import { connectionToolRuleValue } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import {
  alwaysTargets,
  dozoAlwaysAnswered,
  dozoApproveRuleCards,
  findRuleCoveredCards,
  rulesPassCard,
} from "./dozo-rule-cards.js";

const noServer = {
  mcpServer: { findUnique: async () => null },
  $queryRaw: async () => [],
} as unknown as Parameters<typeof alwaysTargets>[0];

const effect = (kind: string, request: unknown = {}, batchActions: unknown = null) =>
  ({ id: "effect-1", kind, request, batchActions }) as Parameters<typeof alwaysTargets>[1];

const allow = (matchKind: string, matchValue: string) =>
  ({ effect: "always_allow", matchKind, matchValue }) as ActionApprovalRule;

describe("alwaysTargets", () => {
  it("names what Always allow on the card saves: the site of a request, else the tool", async () => {
    expect(
      await alwaysTargets(noServer, effect("web_fetch", { url: "https://example.com/a" })),
    ).toEqual({ tools: ["web_fetch"], site: "example.com" });
    expect(await alwaysTargets(noServer, effect("gmail_send"))).toEqual({ tools: ["gmail_send"] });
    expect(await alwaysTargets(noServer, effect("multi", {}, ["a_send", "b_send"]))).toEqual({
      tools: ["a_send", "b_send"],
      batch: true,
    });
  });

  it("names nothing where Always allow saves no approval rule, or not one for every action", async () => {
    expect(await alwaysTargets(noServer, effect("shell", { command: "ls" }))).toBeUndefined();
    expect(await alwaysTargets(noServer, effect("web_fetch"))).toBeUndefined();
    for (const kind of ["command", "http"])
      expect(
        await alwaysTargets(noServer, effect("schedule_create", { watch: { kind } })),
      ).toBeUndefined();
    expect(
      await alwaysTargets(noServer, effect("schedule_create", { watch: { kind: "tool" } })),
    ).toEqual({ tools: ["schedule_create"] });
    expect(await alwaysTargets(noServer, effect("multi", {}, []))).toBeUndefined();
    expect(
      await alwaysTargets(noServer, effect("multi", {}, ["a_send", "resume"])),
    ).toBeUndefined();
    const scoped = { connectionId: "c-1", path: "send", connectionName: "Mail" };
    // The connection is gone since the card was shown.
    expect(await alwaysTargets(noServer, effect("multi", {}, [scoped]))).toBeUndefined();
  });
});

describe("rulesPassCard", () => {
  it("passes a card every action of which an always-allow rule allows", () => {
    expect(
      rulesPassCard([allow("tool", "gmail_send")], "gmail_send", { tools: ["gmail_send"] }),
    ).toBe(true);
    const batch = { tools: ["a_send", "b_send"], batch: true as const };
    expect(rulesPassCard([allow("tool", "a_send")], "multi", batch)).toBe(false);
    expect(rulesPassCard([allow("tool", "a_send"), allow("tool", "b_send")], "multi", batch)).toBe(
      true,
    );
  });

  it("keeps a card no rule passes, or that a block or an ask still holds", () => {
    expect(rulesPassCard([], "gmail_send", { tools: ["gmail_send"] })).toBe(false);
    expect(rulesPassCard([allow("tool", "other")], "gmail_send", { tools: ["gmail_send"] })).toBe(
      false,
    );
    const blocked = [
      allow("tool", "gmail_send"),
      { effect: "deny", matchKind: "connector", matchValue: "gmail" } as ActionApprovalRule,
    ];
    expect(rulesPassCard(blocked, "gmail_send", { tools: ["gmail_send"] })).toBe(false);
    const asked = [
      allow("tool", "a_send"),
      { effect: "require_approval", matchKind: "tool", matchValue: "multi" } as ActionApprovalRule,
    ];
    expect(rulesPassCard(asked, "multi", { tools: ["a_send"], batch: true })).toBe(false);
  });

  it("passes a request to a site only by a rule for that site, not for the tool", () => {
    const site = { tools: ["web_fetch"], site: "example.com" };
    expect(rulesPassCard([allow("tool", "web_fetch")], "web_fetch", site)).toBe(false);
    expect(rulesPassCard([allow("site", "example.com")], "web_fetch", site)).toBe(true);
    expect(rulesPassCard([allow("site", "other.com")], "web_fetch", site)).toBe(false);
    // Every site covers fetches only, as the gate reads it.
    expect(rulesPassCard([allow("site", "*")], "web_fetch", site)).toBe(true);
    const paid = { tools: ["paid_request"], site: "example.com" };
    expect(rulesPassCard([allow("site", "*")], "paid_request", paid)).toBe(false);
  });

  it("passes an action on a connection only by a rule for that connection as it is now", () => {
    const tool = {
      connectionId: "c-1",
      path: "send",
      connectionName: "Mail",
      connectionRevision: 2,
    };
    const card = { tools: [tool], batch: true as const };
    expect(
      rulesPassCard([allow("connection_tool", connectionToolRuleValue(tool))], "multi", card),
    ).toBe(true);
    expect(
      rulesPassCard(
        [allow("connection_tool", connectionToolRuleValue({ ...tool, connectionRevision: 1 }))],
        "multi",
        card,
      ),
    ).toBe(false);
    expect(rulesPassCard([allow("tool", "send")], "multi", card)).toBe(false);
  });
});

/**
 * The member's waiting runs, each with one card: `always` whether it offers Always allow,
 * `recipients` whom an email's card asks about.
 */
function store(
  cards: Array<{
    kind: string;
    always?: boolean;
    effect?: boolean;
    batch?: unknown;
    recipients?: string[];
  }>,
  /** Whether the organization lets its members keep always-allow rules. */
  allowPermanentApprovals = true,
) {
  const ask = (index: number, always: boolean) => ({
    kind: "ask",
    approvalEffectId: `effect-${index}`,
    text: "Allow?",
    status: "pending",
    actions: [
      { id: "allow", label: "Allow once" },
      ...(always ? [{ id: "always", label: "Always allow this tool" }] : []),
      { id: "deny", label: "Deny" },
    ],
    ...(cards[index]!.recipients ? { emailRecipients: cards[index]!.recipients } : {}),
  });
  return {
    run: { findMany: async () => cards.map((_, index) => ({ id: `run-${index}` })) },
    message: {
      findMany: async ({ where }: { where: { runId: string } }) => {
        const index = Number(where.runId.slice(4));
        return [
          { id: `answered-${index}`, threadId: "thread-1", blocks: [] },
          {
            id: `message-${index}`,
            threadId: "thread-1",
            blocks: [ask(index, cards[index]!.always !== false)],
          },
        ];
      },
    },
    externalEffect: {
      findFirst: async ({ where }: { where: { id: string } }) => {
        const index = Number(where.id.slice(7));
        return cards[index]!.effect === false
          ? null
          : {
              id: where.id,
              kind: cards[index]!.kind,
              request: {},
              batchActions: cards[index]!.batch ?? null,
            };
      },
    },
    space: {
      findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals } }),
    },
    spaceSettingOverride: { findUnique: async () => null },
    userActionApprovalRule: { findMany: async () => [allow("tool", "gmail_send")] },
    mcpServer: { findUnique: async () => null },
    $queryRaw: async () => [],
  };
}

describe("findRuleCoveredCards", () => {
  const member = { userId: "user-1", spaceId: "space-1" };

  it("finds the member's waiting cards that offer Always allow for what their rules allow", async () => {
    const prisma = store([
      { kind: "gmail_send" },
      { kind: "slack_post" },
      { kind: "gmail_send", always: false },
      { kind: "gmail_send", effect: false },
      // A batch that cannot be read is left for its person.
      { kind: "multi", batch: "not a list" },
      // Allowing the tool does not approve someone new to email.
      { kind: "gmail_send", recipients: ["new@example.test"] },
    ]) as unknown as Parameters<typeof findRuleCoveredCards>[0];
    expect(await findRuleCoveredCards(prisma, member)).toEqual([
      { runId: "run-0", threadId: "thread-1", messageId: "message-0" },
    ]);
  });

  it("finds none while the organization allows no permanent approvals", async () => {
    const prisma = store([{ kind: "gmail_send" }], false) as unknown as Parameters<
      typeof findRuleCoveredCards
    >[0];
    expect(await findRuleCoveredCards(prisma, member)).toEqual([]);
  });

  it("reads no rules when nothing of the member's waits", async () => {
    const prisma = store([]) as unknown as Parameters<typeof findRuleCoveredCards>[0];
    expect(await findRuleCoveredCards(prisma, member)).toEqual([]);
  });
});

describe("dozoApproveRuleCards", () => {
  it("answers each card Allow once as the member and wakes only the runs it resumed", async () => {
    const answerRunInput = vi.fn(async (input: { runId: string }) => input.runId === "run-0");
    const enqueue = vi.fn();
    const deps = {
      prisma: store([{ kind: "gmail_send" }, { kind: "gmail_send" }]),
      events: { answerRunInput },
      jobs: { enqueue },
    } as unknown as Parameters<typeof dozoApproveRuleCards>[0];
    await dozoApproveRuleCards(deps, { userId: "user-1", spaceId: "space-1" });
    expect(answerRunInput).toHaveBeenCalledWith({
      runId: "run-0",
      threadId: "thread-1",
      messageId: "message-0",
      spaceId: "space-1",
      answeredByUserId: "user-1",
      answer: "allow",
    });
    expect(answerRunInput).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![0]).toMatchObject({ payload: { runId: "run-0" } });
  });
});

describe("dozoAlwaysAnswered", () => {
  it("tells the member's open Rules page to read again", async () => {
    const publishSpaceChange = vi.fn();
    const deps = {
      prisma: { run: { findMany: async () => [] } },
      events: { publishSpaceChange, answerRunInput: vi.fn() },
      jobs: { enqueue: vi.fn() },
    } as unknown as Parameters<typeof dozoAlwaysAnswered>[0];
    await dozoAlwaysAnswered(deps, { userId: "user-1", spaceId: "space-1" });
    expect(publishSpaceChange).toHaveBeenCalledWith("preferences:user-1", "preferences");
    expect(deps.events.answerRunInput).not.toHaveBeenCalled();
  });
});
