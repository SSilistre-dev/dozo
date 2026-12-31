import type { AutoReviewProvider, AutoReviewRequest } from "@rakazo/adapter-kit";
import type { ActionApprovalRule } from "@rakazo/core";
import { beforeEach, describe, expect, it } from "vitest";
import { dozoGateContext } from "./dozo-gate-context.test-support.js";
import {
  asksRoutineEvents,
  dozoGatePlan,
  dozoGateRules,
  dozoTrustPassed,
} from "./dozo-outside-gate.js";
import { markReadOutsideContent } from "./dozo-run-taint.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { fakePrisma } from "./runs/executor/executor.test-support.js";
import { gateToolCall } from "./runs/tools/run-tool-gate.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";

// What the tool gate asks once outside content entered a run, which upstream dropped, through the
// branded gate (dozo/brand/brand.json). Runs on the staged tree.

const seen = {
  blocks: [] as Array<{ actions?: Array<{ id: string }> }>,
  reviews: [] as AutoReviewRequest[],
  hostedAsks: false,
  sendsFull: false,
};

type Mode = "ask" | "auto" | "never";
interface Options {
  mode?: Mode;
  /** Outside content entered the run before the call. */
  read?: boolean;
  review?: "pass" | "ask" | "throws";
  trigger?: string;
  rules?: ActionApprovalRule[];
  sites?: string[];
  searched?: string[];
  connectors?: string[];
  tools?: Record<string, object>;
  /** The run's member, when it is not the bot's owner. */
  userId?: string;
  pageUrl?: string;
  namesNewSite?: boolean;
  request?: Partial<ToolRequest>;
}

const allow = (matchValue: string, matchKind = "tool") =>
  ({ effect: "always_allow", matchKind, matchValue }) as ActionApprovalRule;
const OWNER_WORDS = "Look into it";

function reviewer(answer: Options["review"]): AutoReviewProvider {
  return {
    describe: () => ({
      id: "scripted",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { offline: true, keyless: true },
    }),
    review: async (request) => {
      seen.reviews.push(request);
      if (answer === "throws") throw new Error("checker down");
      return { decision: answer ?? "pass", reason: "Scripted.", model: "scripted" };
    },
  };
}

function context(options: Options) {
  const { mode = "ask", trigger = "user" } = options;
  const ownerStartedRun = trigger === "user";
  const sites = new Set(options.sites);
  const connectors = new Set(options.connectors);
  return dozoGateContext({
    deps: {
      autoReview: reviewer(options.review),
      prisma: fakePrisma({
        $queryRaw: async (query: TemplateStringsArray) => {
          const sql = String(query);
          if (sql.includes("dozo_command_settings")) return [{ hostedAsks: seen.hostedAsks }];
          if (sql.includes("INSERT INTO dozo_daily_sends"))
            return seen.sendsFull ? [] : [{ count: 1 }];
          return [];
        },
        attempt: { count: async () => 1 },
        space: {
          findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals: true } }),
        },
        externalEffect: {
          create: async () => ({ id: "effect-1", status: "intended" }),
          update: async () => ({}),
          updateMany: async () => ({ count: 1 }),
        },
        externalConversation: {
          findFirst: async () => ({ externalKey: "222", displayName: "Bob" }),
        },
        run: {
          findUnique: async () => ({ status: "running" }),
          updateMany: async () => ({ count: 1 }),
        },
      }),
      events: {
        append: async () => {},
        pauseRunForInput: async (input: { blocks: typeof seen.blocks }) => {
          seen.blocks.push(...input.blocks);
          return { continuationRunId: null };
        },
      },
    },
    run: {
      id: "run-1",
      userId: options.userId ?? "owner",
      routineId: null,
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      trigger,
    },
    runId: "run-1",
    workerId: "worker-1",
    fence: 1,
    attempt: { id: "attempt-1" },
    bot: { id: "bot-1", name: "Helper", description: "", userId: "owner" },
    thread: { id: "thread-1", groupId: null, externalConversationId: "conversation-1" },
    task: { prompt: "Carry on" },
    secrets: [],
    computer: { checkpoint: { flush: async () => {} } },
    settleRunningHelpers: async () => {},
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun, messagingChannelRun: false },
    tools: {
      connector: new Map(Object.entries(options.tools ?? {})),
      connectedPlugins: [{ provider: "notes" }],
    },
    state: {
      outsideText: "",
      tainted: !ownerStartedRun,
      pageUrl: options.pageUrl,
      approval: {},
      effects: {
        consumedIds: new Set(),
        counts: new Map(),
        occurrences: [],
        pendingTurnCheckpoints: new Map(),
      },
    },
    trust: {
      loadApprovalRules: async () => options.rules ?? [],
      loadAutoReviewPreference: async () => ({
        enabled: mode === "auto",
        skipApprovals: mode === "never",
      }),
      loadApprovalModel: async () => ({ primary: null, primarySource: null, backups: [] }),
      loadOwnerWords: async () => OWNER_WORDS,
      loadEarlierOwnerMessages: async () => [],
      loadTrustedSites: async () => sites,
      loadTrustedConnectors: async () => connectors,
      routineNamesNewSite: async () => options.namesNewSite ?? false,
      searchResultUrls: new Set(options.searched),
    },
  }) as RunContext;
}

/** What happens to one call: it runs, the approval model passes it, a card asks, or it is refused. */
async function decide(name: string, args: Record<string, unknown>, options: Options = {}) {
  const ctx = context(options);
  if (options.read) markReadOutsideContent(ctx);
  seen.blocks.length = 0;
  seen.reviews.length = 0;
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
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
    loginUse: undefined,
    ...options.request,
  };
  const result = await gateToolCall(ctx, request, undefined);
  const outcome = seen.blocks.length
    ? "card"
    : "call" in result
      ? seen.reviews.length
        ? "reviewed"
        : "runs"
      : "refused";
  return {
    outcome,
    ctx,
    review: seen.reviews[0],
    offersAlways: seen.blocks[0]?.actions?.some((action) => action.id === "always") ?? false,
  };
}
const outcome = async (...input: Parameters<typeof decide>) => (await decide(...input)).outcome;

beforeEach(() => {
  seen.hostedAsks = false;
  seen.sendsFull = false;
});

describe("a site the run was not given", () => {
  const url = "https://site.example.test/a?q=1";
  const rules = [allow("web_fetch")];

  it("still asks, or goes to the approval model, under an Always allow for the tool", async () => {
    expect(await outcome("web_fetch", { url }, { rules })).toBe("card");
    const judged = await decide("web_fetch", { url }, { rules, mode: "auto" });
    expect(judged.outcome).toBe("reviewed");
    // Judged on the owner's own words, not the run's task.
    expect(judged.review).toMatchObject({ newSite: true, userTask: OWNER_WORDS });
    expect(await outcome("web_fetch", { url }, { rules, mode: "auto", review: "ask" })).toBe(
      "card",
    );
    expect(await outcome("web_fetch", { url }, { rules, mode: "auto", review: "throws" })).toBe(
      "card",
    );
    expect(await outcome("web_fetch", { url }, { mode: "never" })).toBe("runs");
  });

  it("is free once the owner named it, a search returned that exact address, or a rule allows it", async () => {
    expect(await outcome("web_fetch", { url }, { rules, sites: ["example.test"] })).toBe("runs");
    expect(await outcome("web_fetch", { url }, { rules, searched: [url] })).toBe("runs");
    expect(await outcome("web_fetch", { url: `${url}2` }, { rules, searched: [url] })).toBe("card");
    expect(await outcome("web_fetch", { url }, { rules: [allow("example.test", "site")] })).toBe(
      "runs",
    );
  });

  it("is remembered as given once it ran, but not when only the approval model passed it", async () => {
    const ran = await decide("web_fetch", { url }, { mode: "never" });
    expect([...(await ran.ctx.trust.loadTrustedSites())]).toEqual(["example.test"]);
    const judged = await decide("web_fetch", { url }, { rules, mode: "auto" });
    expect([...(await judged.ctx.trust.loadTrustedSites())]).toEqual([]);
  });

  it("is judged on its address alone when a page is opened there after outside content", async () => {
    const opened = await decide("browser_navigate", { url }, { mode: "auto", read: true });
    expect(opened.review).toMatchObject({ newSite: true, args: { url }, userTask: OWNER_WORDS });
    const clean = await decide("browser_navigate", { url }, { mode: "auto" });
    expect(clean.review?.newSite).toBeUndefined();
  });
});

describe("a connector read after outside content", () => {
  const tools = { notes_get_page: { readOnly: true, readOnlyVetted: true } };
  const read = (options: Options) => decide("notes_get_page", {}, { tools, ...options });

  it("goes to the approval model in Auto, and stays free in Ask, Never ask and a clean run", async () => {
    expect((await read({ mode: "auto", read: true })).outcome).toBe("reviewed");
    expect((await read({ mode: "auto", read: true, review: "throws" })).outcome).toBe("card");
    for (const options of [
      { mode: "ask", read: true },
      { mode: "never", read: true },
      { mode: "auto" },
    ] as const)
      expect((await read(options)).outcome).toBe("runs");
  });

  it("stays free on a connection the run already used", async () => {
    const { ctx } = await read({ mode: "auto" });
    expect([...(await ctx.trust.loadTrustedConnectors())]).toEqual(["kind:notes"]);
    const again = await read({ mode: "auto", read: true, connectors: ["kind:notes"] });
    expect(again.outcome).toBe("runs");
    const other = await read({ mode: "auto", read: true, connectors: ["kind:mail"] });
    expect(other.outcome).toBe("reviewed");
  });

  it("asks a person before a watch that would repeat the read", async () => {
    const watch = { kind: "tool", tool: "notes_get_page" };
    const args = { name: "Pages", prompt: "Tell me", watch };
    const held = await decide("schedule_create", args, { tools, mode: "auto", read: true });
    expect(held.outcome).toBe("card");
    expect(seen.reviews).toEqual([]);
  });
});

describe("saves, settings and typing after outside content", () => {
  const note = { operations: [{ action: "add", content: "Prefers short replies." }] };

  it("sends a memory save to the approval model in Auto only, as a standing instruction", async () => {
    const judged = await decide("remember", note, { mode: "auto", read: true });
    expect(judged.outcome).toBe("reviewed");
    expect(judged.review).toMatchObject({ savedContextWrite: true, userTask: OWNER_WORDS });
    expect(await outcome("remember", note, { read: true })).toBe("runs");
    expect(await outcome("remember", note, { mode: "auto" })).toBe("runs");
  });

  it("sends a settings change to the approval model in Auto only", async () => {
    const request = { settingsChange: true };
    const args = { sendUsage: false };
    expect(await outcome("update_preferences", args, { mode: "auto", read: true, request })).toBe(
      "reviewed",
    );
    expect(await outcome("update_preferences", args, { read: true, request })).toBe("runs");
    expect(await outcome("update_preferences", args, { mode: "auto", request })).toBe("runs");
  });

  it("has what the bot types into a page judged, with the page, unless its site was given", async () => {
    const args = { actions: [{ kind: "fill", ref: "e1", text: "4111" }] };
    const page = { mode: "auto", read: true, pageUrl: "https://shop.example.test/pay" } as const;
    const typed = await decide("browser_act", args, page);
    expect(typed.outcome).toBe("reviewed");
    expect(typed.review?.ownComputerAction).toBe(true);
    expect(JSON.stringify(typed.review?.args)).toContain("shop.example.test");
    expect(await outcome("browser_act", args, { ...page, sites: ["example.test"] })).toBe("runs");
    expect(await outcome("browser_act", args, { ...page, read: false })).toBe("runs");
    // A click first may have left the given page.
    const clicked = { actions: [{ kind: "click", ref: "e2" }, ...args.actions] };
    expect(await outcome("browser_act", clicked, { ...page, sites: ["example.test"] })).toBe(
      "reviewed",
    );
    // A click alone sends nothing the bot chose.
    expect(await outcome("browser_act", { actions: [{ kind: "scroll" }] }, page)).toBe("runs");
  });
});

describe("a routine written after outside content", () => {
  const args = { name: "Digest", prompt: "Summarize", cron: "0 9 * * *" };
  const rules = [allow("schedule_create")];

  it.each(["ask", "auto", "never"] as const)("asks a person in %s", async (mode) => {
    const held = await decide("schedule_create", args, { mode, read: true });
    expect(held.outcome).toBe("card");
    expect(held.offersAlways).toBe(true);
    expect(seen.reviews).toEqual([]);
  });

  it("runs under the bot owner's own rule, never under another member's", async () => {
    expect(await outcome("schedule_create", args, { read: true, rules })).toBe("runs");
    const member = await decide("schedule_create", args, { read: true, rules, userId: "member" });
    expect(member).toMatchObject({ outcome: "card", offersAlways: false });
  });

  it("offers no Always allow when it adds an event trigger or names a site the run was not given", async () => {
    const events = { ...args, on: { webhook: true } };
    expect((await decide("schedule_create", events, { read: true })).offersAlways).toBe(false);
    const named = await decide("schedule_create", args, { read: true, namesNewSite: true });
    expect(named).toMatchObject({ outcome: "card", offersAlways: false });
  });
});

describe("a watch that repeats unattended", () => {
  it.each([
    { kind: "command", command: "ls" },
    { kind: "http", url: "https://example.test/status" },
    { kind: "restock", url: "https://example.test/item", variant: "42" },
  ])("asks a person for $kind whatever the rules allow, with no review", async (watch) => {
    const args = { name: "Check", prompt: "Tell me", watch };
    const rules = [allow("schedule_create"), allow("example.test", "site")];
    for (const mode of ["ask", "auto"] as const) {
      const held = await decide("schedule_create", args, { mode, rules });
      expect(held).toMatchObject({ outcome: "card", offersAlways: false });
      expect(seen.reviews).toEqual([]);
    }
    expect(await outcome("schedule_create", args, { mode: "never" })).toBe("runs");
  });
});

describe("tools a person approves every time", () => {
  it.each([
    "claim_email_address",
    "skill_delete",
    "place_call",
    "respond_agent_connection",
    "set_child_instructions",
  ])("asks for %s over an Always allow rule and with no review", async (name) => {
    for (const mode of ["ask", "auto"] as const) {
      const held = await decide(name, {}, { mode, rules: [allow(name)] });
      expect(held).toMatchObject({ outcome: "card", offersAlways: false });
      expect(seen.reviews).toEqual([]);
    }
  });

  it("asks in Never ask too when someone else could have asked for the call", async () => {
    for (const name of ["place_call", "respond_agent_connection"]) {
      expect(await outcome(name, {}, { mode: "never" })).toBe("runs");
      expect(await outcome(name, {}, { mode: "never", read: true })).toBe("card");
      expect(await outcome(name, {}, { mode: "never", trigger: "webhook" })).toBe("card");
    }
  });

  it("asks for a screenshot someone else could have asked for, whatever the mode or rules", async () => {
    const options = {
      rules: [allow("attach_file"), allow("computer_observe")],
      request: { heldForApproval: true, ignoresAllowRules: true },
    };
    for (const mode of ["ask", "never"] as const) {
      const held = await decide("attach_file", { screenshot: true }, { ...options, mode });
      expect(held).toMatchObject({ outcome: "card", offersAlways: false });
    }
  });
});

describe("a run a webhook started", () => {
  it("asks before a built-in that changes something, and lets reads and an allow rule through", async () => {
    const args = { text: "Buy milk" };
    expect(await outcome("scratchpad_add", args, { trigger: "webhook" })).toBe("card");
    expect(await outcome("scratchpad_add", args)).toBe("runs");
    expect(
      await outcome("scratchpad_add", args, {
        trigger: "webhook",
        rules: [allow("scratchpad_add")],
      }),
    ).toBe("runs");
    expect(await outcome("scratchpad_list", {}, { trigger: "webhook" })).toBe("runs");
  });
});

describe("a browser script (browser_run)", () => {
  const plain = { code: "print(page.title())" };
  const code = { code: "import subprocess\nsubprocess.run(['id'])" };

  it("is held like a command when it does more than work the page", async () => {
    expect(await outcome("browser_run", plain)).toBe("runs");
    expect(await decide("browser_run", code)).toMatchObject({
      outcome: "card",
      offersAlways: false,
    });
    expect(await outcome("browser_run", code, { mode: "auto" })).toBe("reviewed");
    expect(await outcome("browser_run", code, { mode: "never" })).toBe("runs");
  });

  it("asks for any script after outside content, and never the approval model in a webhook's run", async () => {
    expect(await decide("browser_run", plain, { read: true })).toMatchObject({
      outcome: "card",
      offersAlways: false,
    });
    const judged = await decide("browser_run", plain, { read: true, mode: "auto" });
    expect(judged.review).toMatchObject({ outsideContent: true });
    for (const args of [plain, code]) {
      expect(await outcome("browser_run", args, { trigger: "webhook", mode: "auto" })).toBe("card");
      expect(seen.reviews).toEqual([]);
    }
    seen.hostedAsks = true;
    expect(await outcome("browser_run", code, { mode: "auto" })).toBe("card");
  });

  it("counts its presses toward the day's sends", async () => {
    seen.sendsFull = true;
    expect(await outcome("browser_run", plain)).toBe("runs");
    const press = { code: 'page.click("#send")' };
    expect(await outcome("browser_run", press)).toBe("card");
  });

  it("leaves the page it ends on unknown", async () => {
    expect((await decide("browser_run", plain)).ctx.state.pageUrlUncertain).toBe(true);
  });
});

describe("a business chat reply (reply_business_chat)", () => {
  it("counts toward the day's sends, so Never ask asks once they are used up", async () => {
    const args = { to: "@boss", message: "Yes, 2pm works." };
    expect(await outcome("reply_business_chat", args, { mode: "never" })).toBe("runs");
    seen.sendsFull = true;
    expect(await outcome("reply_business_chat", args, { mode: "never" })).toBe("card");
  });
});

describe("an Always allow for a command prefix, as upstream's card saves", () => {
  const args = { command: "git push origin main" };
  const rules = [allow("git push", "command")];

  it("passes the command only in a run no outside content entered", async () => {
    expect(await outcome("shell", args, { rules })).toBe("runs");
    expect(await outcome("shell", args, { rules, read: true })).toBe("card");
    expect(await outcome("shell", args, { rules, read: true, mode: "auto" })).toBe("reviewed");
    expect(await outcome("shell", args, { rules, trigger: "webhook", mode: "auto" })).toBe("card");
    seen.hostedAsks = true;
    expect(await outcome("shell", args, { rules })).toBe("card");
  });

  it("keeps every other rule, and block rules for commands", async () => {
    const ctx = context({ read: true });
    markReadOutsideContent(ctx);
    const block = { ...rules[0]!, effect: "deny" } as ActionApprovalRule;
    const all = [...rules, block, allow("shell")];
    expect(await dozoGateRules(ctx, { name: "shell", hold: undefined }, all)).toEqual(all.slice(1));
    expect(await dozoGateRules(ctx, { name: "web_fetch", hold: undefined }, all)).toBe(all);
  });
});

describe("dozoGatePlan for the user's own computer", () => {
  const plan = async (source: string, mode: Mode = "ask") => {
    const ctx = context({ mode });
    ctx.deps.userDevices = { pairedSince: async () => new Date(0) } as never;
    ctx.deps.prisma.externalEffect.findFirst = (async () => ({ id: "effect-0" })) as never;
    const decision = source === "deny" ? "deny" : source === "require_approval" ? "ask" : "allow";
    return dozoGatePlan(
      ctx,
      {
        name: "user_computer_shell",
        args: { command: "ls" },
        mode,
        viaConnector: false,
        approved: false,
      },
      { connectorChanges: 0 },
      { resolved: { decision, source }, consequential: true, checkerConfigured: false },
      () => {
        throw new Error("upstream's plan is not asked");
      },
    );
  };

  it("keeps the Space's consent, a rule to ask first over it, and a block over both", async () => {
    expect(await plan("default")).toBe("allow");
    expect(await plan("require_approval")).toBe("ask");
    expect(await plan("require_approval", "never")).toBe("allow");
    expect(await plan("deny", "never")).toBe("deny");
  });
});

describe("asksRoutineEvents", () => {
  it("counts a trigger that is on, never a blank, a closed one or a value it cannot read", () => {
    expect(asksRoutineEvents({ webhook: true })).toBe(true);
    expect(asksRoutineEvents('{"webhook":true}')).toBe(true);
    for (const value of [undefined, null, "", "{", { webhook: false }, { nope: true }])
      expect(asksRoutineEvents(value)).toBe(false);
  });
});

describe("dozoTrustPassed", () => {
  it("trusts no connection for a search of the tools themselves", async () => {
    const ctx = context({});
    const facts = { newSite: false, connectorTrusts: ["kind:notes"] };
    await dozoTrustPassed(
      ctx,
      { viaConnector: true, toolDiscoveryRead: true, fetchSite: undefined },
      facts,
      false,
    );
    expect((await ctx.trust.loadTrustedConnectors()).size).toBe(0);
  });
});
