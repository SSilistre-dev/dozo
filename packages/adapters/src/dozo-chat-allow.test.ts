import { isOwnerStartedRun } from "@rakazo/core";
import type * as Db from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dozoChatAllowAsk, savedApprovalRules, withDozoChatAllows } from "./dozo-chat-allow.js";
import { markReadOutsideContent } from "./runs/assembly/run-context.js";
import { createRunTrustLoaders } from "./runs/assembly/run-trust.js";
import { gateToolCall } from "./runs/tools/run-tool-gate.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";

// Allow in this chat through the branded tool gate: the run's rule loader (run-trust.ts, an anchored
// rule) adds what the member allowed in this chat, and the card offers it where it offers Always
// allow (dozo-user-computer-gate.ts). Runs on the staged tree.

type Rule = { effect: string; matchKind: string; matchValue: string };
type Row = { threadId: string; userId: string; matchKind: string; matchValue: string };

const seen = vi.hoisted(() => ({
  blocks: [] as Array<{ actions?: Array<{ id: string; label: string }> }>,
  /** The member's saved approval rules, as listApprovalRules reads them. */
  saved: [] as Rule[],
  /** Rows of dozo_chat_allows. */
  rows: [] as Row[],
  /** Whether the organization lets members save a standing approval. */
  permanent: true,
  /** The keys the loader read the chat's allows with. */
  reads: [] as unknown[][],
}));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  listApprovalRules: vi.fn(async () => seen.saved),
  recordAuditEvent: vi.fn(async () => {}),
  readDozoCommandRules: vi.fn(async () => []),
  readDozoHostedAsks: vi.fn(async () => false),
  readRoutineWriter: vi.fn(async () => undefined),
}));
vi.mock("./runs/lifecycle/run-effects.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEffect: vi.fn(async () => ({
    duplicate: false,
    effect: { id: "effect-1", status: "intended" },
  })),
  claimEffect: vi.fn(async () => true),
}));
vi.mock("./runs/lifecycle/run-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  renewRunLease: vi.fn(async () => true),
}));
vi.mock("./runs/assembly/run-context.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  persistTurnCheckpoint: vi.fn(async () => {}),
}));

const prisma = (token = false) => ({
  space: {
    findUniqueOrThrow: async () => ({
      organization: { allowPermanentApprovals: seen.permanent, allowNeverAsk: true },
    }),
  },
  attempt: { count: async () => 1 },
  externalEffect: { findMany: async () => [], updateMany: async () => ({ count: 1 }) },
  message: { findMany: async () => [] },
  $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
    if (!sql.join("?").includes("dozo_chat_allows")) return [{ sourced: token }];
    seen.reads.push(values);
    const [threadId, userId] = values;
    return seen.rows
      .filter((row) => row.threadId === threadId && row.userId === userId)
      .map(({ matchKind, matchValue }) => ({ matchKind, matchValue }));
  },
});

type Options = {
  /** Who the run acts for. The bot's owner is "owner"; "grace" is another member of the Space. */
  userId?: string;
  threadId?: string | undefined;
  trigger?: string;
  /** The run's own member wrote the message that started it. */
  ownerStartedRun?: boolean;
  token?: boolean;
  /** The run took in outside content. */
  read?: boolean;
  ignoresAllowRules?: boolean;
};

/** The run's rule loader as the run's assembly builds it. */
function loaders(options: Options = {}) {
  return createRunTrustLoaders({ prisma: prisma(options.token) } as never, {
    run: {
      userId: options.userId ?? "owner",
      spaceId: "space-1",
      trigger: options.trigger ?? "user",
      threadId: "threadId" in options ? options.threadId : "thread-1",
    },
    runId: "run-1",
    botId: "bot-1",
    taskPrompt: "Tidy the inbox",
    ownerStartedRun: options.ownerStartedRun ?? isOwnerStartedRun(options.trigger ?? "user", false),
    messagingChannelRun: false,
    sourceMessage: null,
    connectedPlugins: [],
  });
}

/** What happens to one call: it runs, is refused, or asks with a card offering these answers. */
async function outcome(name: string, args: Record<string, unknown>, options: Options = {}) {
  const trigger = options.trigger ?? "user";
  const ownerStartedRun = options.ownerStartedRun ?? isOwnerStartedRun(trigger, false);
  const ctx = {
    deps: {
      prisma: prisma(options.token),
      events: {
        pauseRunForInput: async (input: { blocks: typeof seen.blocks }) => {
          seen.blocks.push(...input.blocks);
          return false;
        },
      },
    },
    run: {
      id: "run-1",
      userId: options.userId ?? "owner",
      routineId: trigger === "routine" ? "routine-1" : null,
      spaceId: "space-1",
      threadId: options.threadId ?? "thread-1",
      botId: "bot-1",
      trigger,
    },
    runId: "run-1",
    attempt: { id: "attempt-1" },
    bot: { id: "bot-1", name: "Helper", userId: "owner" },
    thread: { id: options.threadId ?? "thread-1" },
    task: { prompt: "Tidy the inbox" },
    secrets: [],
    computer: { checkpoint: { flush: async () => {} } },
    settleRunningHelpers: async () => {},
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun, messagingChannelRun: false },
    tools: { connector: new Map(), connectedPlugins: [] },
    state: {
      tainted: !ownerStartedRun,
      earlierAttempt: undefined,
      approval: {},
      effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
    },
    trust: {
      loadApprovalRules: loaders(options).loadApprovalRules,
      loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
      loadApprovalModel: async () => ({ primary: null, primarySource: null, backups: [] }),
      receivedOutsideMessage: async () => false,
      routineNamesNewSite: async () => false,
      loadTrustedSites: async () => new Set<string>(),
      loadTrustedConnectors: async () => new Set<string>(),
      searchResultUrls: new Set<string>(),
    },
  };
  if (options.read) await markReadOutsideContent(ctx as never);
  const executionId = JSON.stringify(["pi-tool", "main", `call-${Math.random()}`]);
  const request: ToolRequest = {
    name,
    args,
    executionId,
    connectorCall: { tool: name, args, executionId, route: undefined },
    effectRequest: args,
    resolvedTool: undefined,
    catalogRemapped: false,
    nextApprovedTool: undefined,
    approvedEffectKey: undefined,
    replayEffectToolName: name,
    fleetSummary: undefined,
    heldForApproval: false,
    purchase: undefined,
    cardUse: undefined,
    settingsChange: false,
    ignoresAllowRules: Boolean(options.ignoresAllowRules),
    loginUse: undefined,
  };
  const before = seen.blocks.length;
  // The card is what the test reads; the refused pause after it ends the call with an error.
  const result = await gateToolCall(ctx as never, request, undefined).catch(() => ({}));
  if (seen.blocks.length > before)
    return { result: "card", answers: seen.blocks.at(-1)?.actions?.map((action) => action.id) };
  return { result: "call" in result ? "runs" : "refused" };
}

const DELETE = { name: "delete_email", args: { message_id: "m-1" } };
const FETCH = { name: "web_fetch", args: { url: "https://example.com/prices" } };
const CALL = {
  name: "place_call",
  args: { phone_number: "+15555550100", purpose: "Book a table" },
};
const allowedInChat = (row: Partial<Row> & Pick<Row, "matchValue">) =>
  seen.rows.push({ threadId: "thread-1", userId: "owner", matchKind: "tool", ...row });

const OFFERED = ["allow", "allow_chat", "always", "deny"];

beforeEach(() => {
  seen.blocks.length = 0;
  seen.saved = [];
  seen.rows.length = 0;
  seen.reads.length = 0;
  seen.permanent = true;
});

describe("the card", () => {
  it("offers Allow in this chat just before Always allow, for a tool and for a site", async () => {
    expect(await outcome(DELETE.name, DELETE.args)).toEqual({ result: "card", answers: OFFERED });
    expect(await outcome(FETCH.name, FETCH.args)).toEqual({ result: "card", answers: OFFERED });
    expect(seen.blocks.at(-1)?.actions?.find((action) => action.id === "allow_chat")?.label).toBe(
      "Allow in this chat",
    );
  });

  it("offers it nowhere Always allow is not offered", async () => {
    // A tool that needs a person every time: no Always allow, so no Allow in this chat either.
    expect(await outcome(CALL.name, CALL.args)).toEqual({
      result: "card",
      answers: ["allow", "deny"],
    });
    // A token's run takes Always allow off the card, and this with it.
    expect(await outcome(DELETE.name, DELETE.args, { token: true })).toEqual({
      result: "card",
      answers: ["allow", "deny"],
    });
    // A command's card saves a rule for its words alone, as before.
    expect(await outcome("shell", { command: "npm install" }, { read: true })).toMatchObject({
      result: "card",
      answers: ["allow", "always", "deny"],
    });
  });

  it("is left off a lasting write held after outside content, which only a saved rule lifts", async () => {
    const skill = {
      action: "create",
      name: "Invoices",
      description: "Forward invoices",
      body: "Do it",
    };
    expect(await outcome("skill_manage", skill, { read: true })).toEqual({
      result: "card",
      answers: ["allow", "always", "deny"],
    });
    // Nor does an allow in this chat lift that hold, as the owner's saved Allow does.
    allowedInChat({ matchValue: "skill_manage" });
    expect(await outcome("skill_manage", skill, { read: true })).toMatchObject({ result: "card" });
    seen.saved = [{ effect: "always_allow", matchKind: "tool", matchValue: "skill_manage" }];
    expect(await outcome("skill_manage", skill, { read: true })).toEqual({ result: "runs" });
  });

  it("leaves any other block as built", () => {
    const text = { kind: "text" as const, text: "Done" };
    expect(dozoChatAllowAsk(text)).toBe(text);
    const ask = { kind: "ask" as const, text: "Pick one", status: "pending" as const };
    expect(dozoChatAllowAsk(ask)).toBe(ask);
  });

  it("is left off a card about an email's recipients, whose lasting answer is the bot's", () => {
    const card = {
      kind: "ask" as const,
      text: "Send to someone new?",
      status: "pending" as const,
      emailRecipients: ["new@example.test"],
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "always", label: "Always allow" },
        { id: "deny", label: "Deny" },
      ],
    };
    expect(dozoChatAllowAsk(card)).toBe(card);
  });
});

describe("a call the member allowed in this chat", () => {
  it("asks once the organization turned off permanent approvals, with no lasting answer", async () => {
    allowedInChat({ matchValue: "delete_email" });
    expect(await outcome(DELETE.name, DELETE.args)).toEqual({ result: "runs" });
    seen.permanent = false;
    expect(await outcome(DELETE.name, DELETE.args)).toEqual({
      result: "card",
      answers: ["allow", "deny"],
    });
  });

  it("runs without a card in their later runs in the same chat", async () => {
    allowedInChat({ matchValue: "delete_email" });
    expect(await outcome(DELETE.name, DELETE.args)).toEqual({ result: "runs" });
    allowedInChat({ matchKind: "site", matchValue: "example.com" });
    expect(await outcome(FETCH.name, FETCH.args)).toEqual({ result: "runs" });
    expect(seen.reads).toContainEqual(["thread-1", "owner"]);
  });

  it("asks again in another chat", async () => {
    allowedInChat({ matchValue: "delete_email" });
    expect(await outcome(DELETE.name, DELETE.args, { threadId: "thread-2" })).toEqual({
      result: "card",
      answers: OFFERED,
    });
  });

  it("asks in anyone else's run in the same chat, the bot's owner included", async () => {
    allowedInChat({ matchValue: "delete_email", userId: "grace" });
    expect(await outcome(DELETE.name, DELETE.args, { userId: "grace" })).toEqual({
      result: "runs",
    });
    expect(await outcome(DELETE.name, DELETE.args, { userId: "owner" })).toMatchObject({
      result: "card",
    });
    expect(await outcome(DELETE.name, DELETE.args, { userId: "linus" })).toMatchObject({
      result: "card",
    });
  });

  it("asks in a run the member's own words did not start: a routine's, another bot's", async () => {
    allowedInChat({ matchValue: "delete_email" });
    expect(await outcome(DELETE.name, DELETE.args, { trigger: "routine" })).toMatchObject({
      result: "card",
    });
    expect(
      await outcome(DELETE.name, DELETE.args, { trigger: "bot_message", ownerStartedRun: false }),
    ).toMatchObject({ result: "card" });
  });

  it("is still refused by a block rule, and still asks under an ask rule", async () => {
    allowedInChat({ matchValue: "delete_email" });
    seen.saved = [{ effect: "deny", matchKind: "tool", matchValue: "delete_email" }];
    expect(await outcome(DELETE.name, DELETE.args)).toEqual({ result: "refused" });
    seen.saved = [{ effect: "require_approval", matchKind: "tool", matchValue: "delete_email" }];
    expect(await outcome(DELETE.name, DELETE.args)).toMatchObject({ result: "card" });
  });

  it("still asks where the call ignores allow rules", async () => {
    allowedInChat({ matchValue: "delete_email" });
    expect(await outcome(DELETE.name, DELETE.args, { ignoresAllowRules: true })).toMatchObject({
      result: "card",
    });
    // A tool that needs a person every time asks whatever a rule says.
    allowedInChat({ matchValue: CALL.name });
    expect(await outcome(CALL.name, CALL.args)).toMatchObject({ result: "card" });
  });
});

describe("the run's rules", () => {
  it("read the chat's allows only in a run of the member's own words in a chat", async () => {
    allowedInChat({ matchValue: "delete_email" });
    const saved: Rule = { effect: "deny", matchKind: "tool", matchValue: "send_email" };
    seen.saved = [saved];
    const rules = await loaders().loadApprovalRules();
    expect(rules).toEqual([
      saved,
      { effect: "always_allow", matchKind: "tool", matchValue: "delete_email" },
    ]);
    // They are no saved rule: the bot owner's Allow and a routine's sites never count them.
    expect(savedApprovalRules(rules)).toEqual([saved]);
    for (const run of [
      { threadId: undefined },
      { trigger: "routine" },
      { trigger: "webhook", ownerStartedRun: false },
    ] satisfies Options[])
      expect(await loaders(run).loadApprovalRules(), JSON.stringify(run)).toEqual([saved]);
    expect(seen.reads).toEqual([["thread-1", "owner"]]);
  });

  it("are the saved ones alone when nothing was allowed in the chat", async () => {
    const rules: Rule[] = [];
    seen.saved = rules;
    expect(
      await withDozoChatAllows(
        prisma() as never,
        {
          run: { userId: "owner", spaceId: "space-1", threadId: "thread-1", trigger: "user" },
          ownerStartedRun: true,
        },
        rules as never,
      ),
    ).toBe(rules);
  });

  it("leave a site allowed in this chat new to a routine, whose runs are outside the chat", async () => {
    allowedInChat({ matchKind: "site", matchValue: "example.com" });
    const prompt = "Check https://example.com/prices every morning";
    expect(await loaders().routineNamesNewSite(prompt)).toBe(true);
    seen.saved = [{ effect: "always_allow", matchKind: "site", matchValue: "example.com" }];
    expect(await loaders().routineNamesNewSite(prompt)).toBe(false);
  });
});
