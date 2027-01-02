import type {
  AdapterContext,
  ComputerAction,
  ComputerRef,
  ProcessEvent,
} from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { dozoOthersAllowRefused } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dozoGateContext } from "./dozo-gate-context.test-support.js";
import { withLockedSites } from "./dozo-locked-sites.js";
import { markReadOutsideContent } from "./dozo-run-taint.js";
import { guardSignedIn } from "./dozo-signed-in-guard.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { fakePrisma } from "./runs/executor/executor.test-support.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";
import { gateToolCall } from "./runs/tools/run-tool-gate.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";

// The bot's own browser on its computer, where its member is signed in to example.test: what asks,
// what an answer covers, and what holds while a call runs. Through the branded gate, on the staged tree.

type Mode = "ask" | "auto" | "never";
interface World {
  mode: Mode;
  trigger: string;
  /** Who runs it; "ada" is signed in to example.test. */
  userId: string;
  threadId: string;
  runId: string;
  read: boolean;
  channel: boolean;
  /** More facts about who started it. */
  source: Partial<RunContext["source"]>;
  /**
   * What the browser shows, one answer per look; the last one stays. "a b" is address a in front
   * with address b in a window beside it.
   */
  pages: string[];
  guards: boolean;
  signedIn: { site: string; userId: string | null }[];
}
const plain: World = {
  mode: "never",
  trigger: "user",
  userId: "ada",
  threadId: "chat-1",
  runId: "run-1",
  read: false,
  channel: false,
  source: {},
  pages: ["https://example.test/home"],
  guards: true,
  signedIn: [{ site: "example.test", userId: "ada" }],
};

/** Answers kept between calls, as the database keeps them. */
let answers: { threadId: string; userId: string; site: string; allowed: string; runId: string }[];
let cards: Extract<MessageBlock, { kind: "ask" }>[];
/** The call comes back approved, as its effect is stored then. */
let replayed = false;
let stored: Record<string, unknown> | undefined;
let asked: string[];

beforeEach(() => {
  vi.stubEnv("DOZO_SITE_SIGN_INS", "on");
  answers = [];
  cards = [];
  stored = undefined;
  asked = [];
});
afterEach(() => vi.unstubAllEnvs());

function sandbox(world: World) {
  const pages = [...world.pages];
  const acted: ComputerAction[] = [];
  return {
    acted,
    async *execute(_ref: ComputerRef, command: { argv: string[] }): AsyncIterable<ProcessEvent> {
      const last = command.argv.at(-1)!;
      if (!last.startsWith("{")) {
        // The gate of a file write asks where its path leads.
        yield { type: "stdout", data: last } as ProcessEvent;
        yield { type: "exit", code: 0 } as ProcessEvent;
        return;
      }
      const request = JSON.parse(last) as { op: string; sites: string[] };
      asked.push(request.op);
      const visible = (pages.length > 1 ? pages.shift()! : pages[0]!).split(" ");
      const [url] = visible;
      const broken = url === "broken";
      const hosts = visible
        .filter((address) => URL.canParse(address))
        .map((address) => new URL(address).hostname);
      const shown = request.sites.filter((site) =>
        hosts.some((host) => host === site || host.endsWith(`.${site}`)),
      );
      const reply = broken ? { ok: false } : { ok: true, url, shown, guards: world.guards };
      yield { type: "stdout", data: JSON.stringify(reply) } as ProcessEvent;
      yield { type: "exit", code: 0 } as ProcessEvent;
    },
    act: async (_ref: ComputerRef, request: { actions: ComputerAction[] }) => {
      acted.push(...request.actions);
      return { completed: request.actions.length };
    },
    observe: async () => ({ image: "picture" }),
  };
}

function context(world: World) {
  const screen = sandbox(world);
  const ctx = dozoGateContext({
    deps: {
      sandbox: screen,
      prisma: fakePrisma({
        $queryRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
          const sql = String(query);
          if (sql.includes("INSERT INTO dozo_daily_sends")) return [{ count: 1 }];
          if (!sql.includes("FROM dozo_site_sign_ins")) return [];
          const [userId, computerId, botId, , threadId, , runId] = values;
          expect([computerId, botId]).toEqual(["computer-1", "bot-1"]);
          const given = (site: string, allowed: string) =>
            answers.some(
              (answer) =>
                answer.site === site &&
                answer.allowed === allowed &&
                answer.threadId === threadId &&
                answer.userId === userId &&
                answer.runId === runId,
            );
          return [...new Set(world.signedIn.map(({ site }) => site))].map((site) => {
            const mine = world.signedIn.some((row) => row.site === site && row.userId === userId);
            return {
              site,
              mine,
              page: mine && given(site, "page"),
              command: mine && given(site, "command"),
            };
          });
        },
        $executeRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
          if (String(query).includes("INTO dozo_site_sign_in_answers")) {
            const [, threadId, userId, site, allowed, runId] = values as string[];
            answers.push({
              threadId: threadId!,
              userId: userId!,
              site: site!,
              allowed: allowed!,
              runId: runId!,
            });
          }
          return 1;
        },
        attempt: { count: async () => 1 },
        space: {
          findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals: true } }),
        },
        externalEffect: {
          findMany: async () => [],
          findUnique: async () =>
            replayed
              ? {
                  id: "effect-1",
                  status: "approved",
                  runId: world.runId,
                  spaceId: "space-1",
                  request: stored,
                }
              : null,
          create: async ({ data }: { data: { request: Record<string, unknown> } }) => {
            stored = structuredClone(data.request);
            return { id: "effect-1", status: "intended", request: data.request };
          },
          update: async () => ({}),
          updateMany: async () => ({ count: 1 }),
        },
        run: {
          findUnique: async () => ({ status: "running" }),
          updateMany: async () => ({ count: 1 }),
        },
      }),
      events: {
        append: async () => {},
        pauseRunForInput: async (input: { blocks: typeof cards }) => {
          cards.push(...input.blocks);
          return { continuationRunId: null };
        },
      },
    },
    run: {
      id: world.runId,
      userId: world.userId,
      routineId: null,
      spaceId: "space-1",
      threadId: world.threadId,
      botId: "bot-1",
      trigger: world.trigger,
    },
    runId: world.runId,
    workerId: "worker-1",
    fence: 1,
    attempt: { id: "attempt-1" },
    bot: { id: "bot-1", name: "Helper", description: "", userId: "ada" },
    thread: { id: world.threadId, groupId: null },
    task: { prompt: "Carry on" },
    secrets: [],
    computer: {
      stored: { id: "computer-1" },
      get: async () => ({ id: "computer-1", kind: "docker", providerRef: "ref" }),
      checkpoint: { flush: async () => {} },
      mode: "dedicated",
    },
    providers: { browser: { purchaseCheck: async () => ({ purchase: null }) } },
    settleRunningHelpers: async () => {},
    context: { signal: new AbortController().signal, botId: "bot-1" },
    source: {
      ownerStartedRun: world.trigger === "user",
      messagingChannelRun: world.channel,
      ...world.source,
    },
    tools: { connector: new Map(), connectedPlugins: [] },
    state: {
      outsideText: "",
      tainted: false,
      approval: {},
      effects: {
        consumedIds: new Set(),
        counts: new Map(),
        occurrences: [],
        pendingTurnCheckpoints: new Map(),
      },
    },
    trust: {
      loadApprovalRules: async () => [],
      loadAutoReviewPreference: async () => ({
        enabled: world.mode === "auto",
        skipApprovals: world.mode === "never",
      }),
      loadApprovalModel: async () => ({ primary: null, primarySource: null, backups: [] }),
      loadOwnerWords: async () => "",
      loadEarlierOwnerMessages: async () => [],
    },
  }) as RunContext;
  if (world.read) markReadOutsideContent(ctx);
  return { ctx, screen };
}

async function gate(
  name: string,
  args: Record<string, unknown>,
  change: Partial<World> = {},
  request: Partial<ToolRequest> = {},
) {
  const world = { ...plain, ...change };
  const { ctx, screen } = context(world);
  cards.length = 0;
  replayed = request.approvedEffectKey !== undefined;
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
  const result = await gateToolCall(
    ctx,
    {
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
      ...request,
    } as ToolRequest,
    undefined,
  );
  const error = "result" in result ? (result.result as { error?: string })?.error : undefined;
  return {
    outcome: cards.length ? "card" : "call" in result ? "runs" : "refused",
    card: cards[0],
    error,
    ctx,
    screen,
    call: "call" in result ? result.call : undefined,
  };
}
const outcome = async (...input: Parameters<typeof gate>) => (await gate(...input)).outcome;

/** The person pressed Allow on the last card: its call comes back as it was stored. */
const allowed = (name: string, change: Partial<World> = {}) =>
  gate(name, structuredClone(stored!), change, {
    nextApprovedTool: name,
    approvedEffectKey: "effect-key",
  });

const click = () => ({ actions: [{ kind: "click", ref: "e1" }] });
const clickAt = () => ({ actions: [{ kind: "click", x: 1, y: 1 }] });
const ELSEWHERE = ["https://other.test/"];

describe("working on a site the person is signed in to", () => {
  it.each(["ask", "auto", "never"] as const)("asks in %s mode, naming the site", async (mode) => {
    const { outcome: done, card } = await gate("browser_act", click(), { mode });
    expect(done).toBe("card");
    expect(card?.text).toBe("Let this bot act on example.test, where you're signed in?");
    expect(card?.detail).toContain('"ref":"e1"');
    expect(card?.actions).toEqual([
      { id: "allow", label: "Allow in this chat" },
      { id: "deny", label: "Deny" },
    ]);
    expect(await outcome("computer_act", clickAt(), { mode })).toBe("card");
    expect(await outcome("browser_run", { code: 'page.click("#a")' }, { mode })).toBe("card");
  });

  it("holds the answer for that bot, site and chat", async () => {
    await gate("browser_act", click());
    expect((await allowed("browser_act")).outcome).toBe("runs");
    expect(await outcome("browser_act", click())).toBe("runs");
    expect(await outcome("browser_act", click(), { runId: "run-2" })).toBe("runs");
    expect(await outcome("browser_act", click(), { threadId: "chat-2" })).toBe("card");
    const both = [...plain.signedIn, { site: "second.test", userId: "ada" }];
    const second = { signedIn: both, pages: ["https://www.second.test/"] };
    expect((await gate("browser_act", click(), second)).card?.text).toContain("second.test");
  });

  it("does not ask to open or read it, or on any other site", async () => {
    expect(await outcome("browser_navigate", { url: "https://example.test/" })).toBe("runs");
    expect(await outcome("browser_snapshot", {})).toBe("runs");
    expect(await outcome("computer_observe", {})).toBe("runs");
    // Its own source view and the files it makes are the site's too.
    for (const url of ["view-source:https://example.test/", "blob:https://example.test/1"])
      expect(await outcome("browser_act", click(), { pages: [url] })).toBe("card");
    for (const url of [
      ...ELSEWHERE,
      "https://notexample.test/",
      "https://example.test.evil.org/",
      "",
    ])
      expect(await outcome("browser_act", click(), { pages: [url] })).toBe("runs");
  });

  it("asks for the screen when the site is in a window beside, and for the page tools only in front", async () => {
    const pages = ["https://other.test/ https://example.test/"];
    expect(await outcome("computer_act", clickAt(), { pages })).toBe("card");
    expect(await outcome("browser_act", click(), { pages })).toBe("runs");
  });

  it("refuses when the page moved on after the question, and when it cannot be told", async () => {
    await gate("browser_act", click());
    const both = [...plain.signedIn, { site: "second.test", userId: "ada" }];
    const moved = await allowed("browser_act", { signedIn: both, pages: ["https://second.test/"] });
    expect([moved.outcome, moved.error]).toEqual(["refused", expect.stringContaining("moved on")]);
    expect(answers).toEqual([]);
    expect(await outcome("browser_act", click(), { pages: ["broken"] })).toBe("refused");
    expect(await outcome("browser_act", click(), { guards: false })).toBe("refused");
  });

  it("counts only an answer its own card asked for", async () => {
    const forged = { signedInUse: { allowed: "page", sites: ["example.test"], once: false } };
    expect(await outcome("browser_act", { ...click(), ...forged })).toBe("card");
    // An approval from before the site was asked about names none.
    const old = { nextApprovedTool: "browser_act", approvedEffectKey: "effect-key" };
    expect(await outcome("browser_act", click(), {}, old)).toBe("refused");
  });

  it("leaves a payment its own card, and that call alone may use the site", async () => {
    const purchase = { site: "example.test", label: "Pay", amount: "1", steps: [0] } as never;
    const paying = await gate("browser_act", click(), { mode: "ask" }, { purchase });
    expect(paying.outcome).toBe("card");
    expect(paying.card?.text).not.toContain("signed in");
    expect(answers).toEqual([]);
    // Once paid for, its steps reach the page: the site is not locked for that call.
    const change = { nextApprovedTool: "browser_act", approvedEffectKey: "effect-key", purchase };
    const paid = await gate("browser_act", structuredClone(stored!), { mode: "ask" }, change);
    expect(paid.outcome).toBe("runs");
    const locks = async (call: ToolCall) => {
      let locked: unknown = "not called";
      paid.ctx.providers.browser.act = async (_ref, request, used) => {
        locked = (withLockedSites(request, used) as { lockedSites?: string[] }).lockedSites;
        return { ok: true, completed: 1, uncertain: false, url: "", title: "" };
      };
      await guardSignedIn((run) =>
        run.providers.browser.act({} as ComputerRef, { actions: [] } as never, run.context),
      )(paid.ctx, call);
      return locked;
    };
    expect(await locks(paid.call!)).toBeUndefined();
    expect(await locks({ ...paid.call!, args: click() })).toEqual(["example.test"]);
  });

  it("is nothing while the server has it off", async () => {
    vi.stubEnv("DOZO_SITE_SIGN_INS", "off");
    expect(await outcome("browser_act", click())).toBe("runs");
    expect(await outcome("browser_act", click(), { trigger: "webhook" })).toBe("runs");
    vi.stubEnv("DOZO_SITE_SIGN_INS", undefined);
    expect(await outcome("browser_act", click())).toBe("runs");
    expect(asked).toEqual([]);
  });
});

describe("a run someone else's text started", () => {
  const starts: [string, Partial<World>][] = [
    ["a webhook", { trigger: "webhook" }],
    ["an e-mail", { trigger: "email" }],
    ["a team channel", { trigger: "messaging", channel: true }],
    [
      "someone else in a chat app",
      { trigger: "messaging", source: { nonOwnerMessagingRun: true } },
    ],
    ["an unverified sender", { trigger: "messaging", source: { senderUnverified: true } }],
    ["another bot", { trigger: "bot_message" }],
  ];

  it.each(starts)(
    "from %s asks before any use of the site, in every mode",
    async (_name, start) => {
      for (const mode of ["ask", "auto", "never"] as const) {
        const from = { ...start, mode };
        for (const [name, args] of [
          ["browser_navigate", { url: "https://www.example.test/inbox" }],
          ["browser_snapshot", {}],
          ["browser_act", click()],
          ["computer_observe", {}],
          ["computer_act", clickAt()],
          ["attach_file", { screenshot: true }],
        ] as const)
          expect([name, mode, await outcome(name, { ...args }, from)]).toEqual([
            name,
            mode,
            "card",
          ]);
      }
    },
  );

  it("is not covered by what the person allowed in the chat, nor by an earlier run's answer", async () => {
    await gate("browser_act", click());
    await allowed("browser_act");
    const mail = { trigger: "webhook", runId: "mail-1" };
    const { card } = await gate("browser_snapshot", {}, mail);
    expect(card?.text).toBe(
      "Let this bot use example.test, where you're signed in, for a task you didn't start?",
    );
    expect(card?.actions?.[0]).toEqual({ id: "allow", label: "Allow for this run" });
    expect((await allowed("browser_snapshot", mail)).outcome).toBe("runs");
    expect(await outcome("browser_act", click(), mail)).toBe("runs");
    expect(await outcome("browser_act", click(), { ...mail, runId: "mail-2" })).toBe("card");
  });

  it("asks before a command, which could reach the browser too", async () => {
    const mail = { trigger: "webhook" };
    const { card } = await gate("shell", { command: "python3 drive.py" }, mail);
    expect(card?.text).toBe(
      "Let this bot run commands while you're signed in to example.test, for a task you didn't start?",
    );
    expect(card?.detail).toBe("python3 drive.py");
    for (const [name, args] of [
      ["write_file", { path: "a.sh", content: "x" }],
      ["launch_app", { app: "terminal" }],
      ["browser_run", { code: "import os" }],
    ] as const)
      expect([name, await outcome(name, { ...args }, mail)]).toEqual([name, "card"]);
    expect(await outcome("shell", { command: "ls" }, mail)).toBe("runs");
    expect(await outcome("shell", { command: "python3 drive.py" }, { ...mail, signedIn: [] })).toBe(
      "runs",
    );
  });
});

describe("commands in the person's own run", () => {
  const command = () => ({ command: "python3 drive.py" });

  it("ask once per chat after outside content came in, and not before", async () => {
    expect(await outcome("shell", command())).toBe("runs");
    expect(await outcome("shell", command(), { read: true })).toBe("card");
    expect((await allowed("shell", { read: true })).outcome).toBe("runs");
    expect(await outcome("shell", { command: "make build" }, { read: true })).toBe("runs");
    expect(await outcome("shell", command(), { read: true, threadId: "chat-2" })).toBe("card");
  });

  it("keep the command's own card where the mode already asks", async () => {
    const { card } = await gate("shell", command(), { mode: "ask", read: true });
    expect(card?.text).toBe("Run on the bot's computer?");
  });

  it("ask for a script that leaves the page tools, outside content or not", async () => {
    const { card } = await gate("browser_run", { code: "import os" }, { pages: ELSEWHERE });
    expect(card?.text).toBe("Let this bot run commands while you're signed in to example.test?");
  });
});

describe("another person's run", () => {
  it("cannot use the site, and no card offers it", async () => {
    const other = { userId: "ben" };
    for (const [name, args] of [
      ["browser_navigate", { url: "https://example.test/" }],
      ["browser_snapshot", {}],
      ["browser_act", click()],
      ["computer_act", clickAt()],
    ] as const) {
      const { outcome: done, error } = await gate(name, { ...args }, other);
      expect([name, done, error]).toEqual([name, "refused", expect.stringContaining("only they")]);
    }
    expect(await outcome("browser_act", click(), { ...other, pages: ELSEWHERE })).toBe("runs");
    // Its commands follow their own rules: nothing here is theirs to allow.
    expect(await outcome("shell", { command: "python3 a.py" }, { ...other, read: true })).toBe(
      "runs",
    );
    // The person who signed in left: nobody can allow it any more.
    const gone = { signedIn: [{ site: "example.test", userId: null }] };
    expect(await outcome("browser_act", click(), gone)).toBe("refused");
  });

  it("does not answer the card either: a Space or bot owner can only deny it", async () => {
    await gate("browser_act", click());
    const effect = { kind: "browser_act", request: stored };
    expect(dozoOthersAllowRefused({ userId: "ada" }, "boss", "allow", effect)).toBe(true);
    expect(dozoOthersAllowRefused({ userId: "ada" }, "boss", "deny", effect)).toBe(false);
    expect(dozoOthersAllowRefused({ userId: "ada" }, "ada", "allow", effect)).toBe(false);
  });
});

it("never lets a tool name the folder the browser keeps its data in", async () => {
  const path = ".browser-profiles/chromium-bot-1/Default/Cookies";
  for (const [name, args] of [
    ["read_file", { path }],
    ["attach_file", { path }],
    ["shell", { command: `cat ${path}` }],
    ["browser_act", { actions: [{ kind: "upload", ref: "e1", paths: [path] }] }],
  ] as const)
    expect([name, await outcome(name, { ...args }, { pages: ELSEWHERE })]).toEqual([
      name,
      "refused",
    ]);
});

describe("while a call runs", () => {
  const call = (name: string, args: Record<string, unknown> = {}) =>
    ({ name, args, finish: async (result: unknown) => result }) as unknown as ToolCall;

  /** Runs a page tool's handler against a browser that ends on this result. */
  async function page(name: "snapshot" | "act" | "run", ends: object, change: Partial<World>) {
    const { ctx } = context({ ...plain, ...change });
    const seen: { locked?: string[] } = {};
    const method = async (_ref: unknown, request: object, used: AdapterContext) => {
      seen.locked = (withLockedSites(request, used) as { lockedSites?: string[] }).lockedSites;
      return ends;
    };
    Object.assign(ctx.providers.browser, { snapshot: method, act: method, run: method });
    const handler = guardSignedIn(async (run) => {
      const browser = run.providers.browser as unknown as Record<string, typeof method>;
      return browser[name]!({}, {}, run.context);
    });
    const result = await handler(ctx, call(`browser_${name}`));
    return { result: result as Record<string, unknown>, ...seen };
  }

  it("names the sites the computer must take no step on, until each is allowed", async () => {
    const ends = { ok: true, completed: 1, url: "https://other.test/", title: "Other" };
    expect((await page("act", ends, {})).locked).toEqual(["example.test"]);
    expect((await page("run", ends, {})).locked).toEqual(["example.test"]);
    await gate("browser_act", click());
    await allowed("browser_act");
    expect((await page("act", ends, {})).locked).toBeUndefined();
    expect((await page("act", ends, { trigger: "webhook" })).locked).toEqual(["example.test"]);
  });

  it("gives back no page of the site where it may not be read", async () => {
    const secret = { title: "Inbox of Ada", tree: "secret", elements: [], output: "secret" };
    for (const name of ["snapshot", "act", "run"] as const)
      for (const ends of [
        { ...secret, url: "https://example.test/inbox?token=secret" },
        { ...secret, url: "https://other.test/", tree: "[frame https://example.test]\nsecret" },
      ]) {
        const mail = await page(name, { ok: true, ...ends }, { trigger: "webhook" });
        expect(JSON.stringify(mail.result)).not.toMatch(/secret|Ada/);
        expect(mail.result.error).toContain("example.test");
        expect(
          (await page(name, { ok: true, ...ends }, { userId: "ben" })).result.error,
        ).toBeDefined();
        // The person's own run may read it.
        expect((await page(name, { ok: true, ...ends }, {})).result.title).toBe("Inbox of Ada");
      }
  });

  it("stops screen steps where the page moves to the site, and shows no picture of it", async () => {
    const steps = [1, 2, 3].map((x) => ({ kind: "click", x, y: 1 }) as unknown as ComputerAction);
    const run = async (change: Partial<World>, observe: boolean) => {
      const { ctx, screen } = context({ ...plain, ...change });
      const handler = guardSignedIn((guarded) =>
        guarded.deps.sandbox.act({} as ComputerRef, { actions: steps, observe }, ctx.context),
      );
      const result = await handler(ctx, call("computer_act"));
      return { result: result as Record<string, unknown>, acted: screen.acted.length };
    };
    const moves = [...ELSEWHERE, ...ELSEWHERE, "https://example.test/"];
    const stopped = await run({ pages: moves }, false);
    expect(stopped.acted).toBe(2);
    expect(stopped.result).toMatchObject({ ok: false, completed: 2 });
    expect((await run({ pages: ["broken"] }, false)).acted).toBe(0);
    // The last step lands there: the person's own run sees it, a run from outside does not.
    const last = [...ELSEWHERE, ...ELSEWHERE, ...ELSEWHERE, "https://example.test/"];
    expect((await run({ pages: last }, true)).result.observation).toBeDefined();
    const mail = await run({ pages: last, trigger: "webhook" }, true);
    expect(mail.result).toMatchObject({ ok: false, completed: 3 });
    expect(mail.result.observation).toBeUndefined();
  });
});
