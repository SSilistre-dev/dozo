import type { ActionApprovalRule } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import {
  connectorTrustKeys,
  dozoAddressGiven,
  dozoRunTrustLoaders,
  isRunTainted,
  markReadOutsideContent,
  noteSearchResults,
  noteToolResult,
  runStartsTainted,
} from "./dozo-run-taint.js";
import {
  ROUTINE_APP_DATA_NOTE,
  ROUTINE_RESTOCK_NOTE_START,
  routineMcpEventNote,
} from "./routines/routine-watch.prompt.js";

function run(options: { attempts?: number; message?: boolean; tainted?: boolean } = {}) {
  const count = vi.fn(async () => options.attempts ?? 1);
  const ctx = {
    runId: "run-1",
    deps: { prisma: { attempt: { count } } },
    state: { tainted: options.tainted ?? false, outsideText: "" },
    trust: { receivedOutsideMessage: async () => options.message ?? false },
  };
  return ctx as typeof ctx & Parameters<typeof isRunTainted>[0];
}

describe("isRunTainted", () => {
  it("is false for a clean first attempt, true for a resumed one or one a message joined", async () => {
    expect(await isRunTainted(run())).toBe(false);
    for (const options of [{ attempts: 2 }, { message: true }, { tainted: true }]) {
      const ctx = run(options);
      expect(await isRunTainted(ctx)).toBe(true);
      expect(ctx.state.tainted).toBe(true);
    }
  });

  it("counts the run's attempts once, and stops looking once outside content is known", async () => {
    const ctx = run();
    await isRunTainted(ctx);
    await isRunTainted(ctx);
    expect(ctx.deps.prisma.attempt.count).toHaveBeenCalledTimes(1);
    markReadOutsideContent(ctx, "a page");
    ctx.trust.receivedOutsideMessage = async () => {
      throw new Error("not asked");
    };
    expect(await isRunTainted(ctx)).toBe(true);
    expect(ctx.state.outsideText).toBe("a page");
  });
});

describe("noteToolResult", () => {
  it.each(["web_fetch", "shell", "read_email", "message_agent", "some_new_tool", "browser_run"])(
    "marks the run for %s, whose result others can write, also when it failed",
    async (name) => {
      const ctx = run();
      noteToolResult(ctx, name, {}, undefined);
      expect(await isRunTainted(ctx)).toBe(true);
    },
  );

  it.each(["save_memory", "ask_user", "schedule_create", "update_bot"])(
    "keeps the text of %s, the bot's own state, without marking the run",
    async (name) => {
      const ctx = run();
      noteToolResult(ctx, name, {}, { ok: "saved" });
      noteToolResult(ctx, name, {}, undefined);
      expect(await isRunTainted(ctx)).toBe(false);
      expect(ctx.state.outsideText).toContain("saved");
    },
  );

  it("marks the run for another bot's profile", async () => {
    const ctx = run();
    noteToolResult(ctx, "update_bot", { bot_id: "bot-2" }, { ok: true });
    expect(await isRunTainted(ctx)).toBe(true);
  });

  it("tells the user's own computer from content beyond it", () => {
    const ctx = run();
    noteToolResult(ctx, "user_computer_shell", {}, { stdout: "x" });
    expect(ctx.state).toMatchObject({ tainted: true });
    expect(ctx.state.taintedBeyondOwnComputer).toBeFalsy();
    noteToolResult(ctx, "web_fetch", {}, "page");
    expect(ctx.state.taintedBeyondOwnComputer).toBe(true);
  });
});

describe("runStartsTainted", () => {
  const clean = {
    trigger: "user",
    taskPrompt: "Look into it",
    ownerStartedRun: true,
    meetingText: false,
    history: [],
    saved: {},
  } satisfies Parameters<typeof runStartsTainted>[0];
  const mcpEvent = routineMcpEventNote({ events: [], gap: false } as never);

  it("is false for the owner's own message, and for a note's text outside a routine", () => {
    expect(runStartsTainted(clean)).toBe(false);
    expect(runStartsTainted({ ...clean, taskPrompt: `Explain${mcpEvent}` })).toBe(false);
    expect(runStartsTainted({ ...clean, trigger: "routine" })).toBe(false);
  });

  it.each([
    ["someone else started it", { ownerStartedRun: false }],
    ["it is a helper's", { trigger: "helper" }],
    ["it reports a helper's result", { trigger: "helper_result" }],
    ["a meeting is in it", { meetingText: true }],
    ["an MCP event started it", { trigger: "routine", taskPrompt: `Look${mcpEvent}` }],
    ["a restock started it", { trigger: "routine", taskPrompt: ROUTINE_RESTOCK_NOTE_START }],
    ["an app's data started it", { trigger: "routine", taskPrompt: ROUTINE_APP_DATA_NOTE }],
    ["it resumes a saved turn", { saved: { turnCheckpoint: "saved" } }],
    ["its saved turn could not be read", { saved: { checkpointLoadError: new Error("bad") } }],
    [
      "its history replays a tool's result",
      { history: [{ segments: [{ steps: [{ calls: [{ result: "a page" }] }] }] }] as never },
    ],
  ])("is true when %s", (_case, facts) => {
    expect(runStartsTainted({ ...clean, ...facts })).toBe(true);
  });
});

describe("connectorTrustKeys", () => {
  it("tells apps, installed resources and a batch's actions apart", () => {
    expect(connectorTrustKeys(undefined, undefined, "gmail", [])).toEqual(["kind:gmail"]);
    const route = { connectorId: "installed", resourceId: "api-1" };
    expect(connectorTrustKeys(undefined, route, "installed", [])).toEqual([
      "resource:installed:api-1",
    ]);
    expect(
      connectorTrustKeys(["GOOGLE_DRIVE_LIST", "google", "OTHER_READ"], undefined, "composio", [
        "google",
        "Google_Drive",
      ]),
    ).toEqual(["kind:composio:google_drive", "kind:composio:google", "kind:composio:other_read"]);
    expect(connectorTrustKeys([], undefined, "composio", [])).toEqual([]);
  });
});

describe("dozoRunTrustLoaders", () => {
  function loaders(rows: object[], options: { words?: string; rules?: ActionApprovalRule[] } = {}) {
    const findMany = vi.fn(async () => rows);
    const loadOwnerWords = vi.fn(async () => options.words ?? "");
    const trust = dozoRunTrustLoaders({ prisma: { externalEffect: { findMany } } } as never, {
      runId: "run-1",
      connectedPlugins: [{ provider: "notes" }],
      loadOwnerWords,
      loadApprovalRules: async () => options.rules ?? [],
    });
    return { trust, findMany };
  }

  it("trusts sites the owner named and ones passed earlier, not ones only the model passed", async () => {
    const { trust, findMany } = loaders(
      [
        { request: { url: "https://a.passed.test/x" }, reviewDecision: null },
        { request: { url: "https://judged.test/x" }, reviewDecision: "pass" },
        { request: { url: 7 }, reviewDecision: null },
        { request: null, reviewDecision: null },
      ],
      { words: "See https://docs.named.test/page" },
    );
    expect([...(await trust.loadTrustedSites())].sort()).toEqual(["named.test", "passed.test"]);
    await trust.loadTrustedSites();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("finds a site a routine's prompt names that neither the run nor a rule was given", async () => {
    const { trust } = loaders([], {
      words: "Watch https://named.test",
      rules: [{ effect: "always_allow", matchKind: "site", matchValue: "ruled.test" }],
    });
    expect(await trust.routineNamesNewSite("Read https://named.test and https://ruled.test")).toBe(
      false,
    );
    expect(await trust.routineNamesNewSite("Read https://other.test")).toBe(true);
  });

  it("trusts the connections the run already used, never a built-in or a row it cannot read", async () => {
    const { trust, findMany } = loaders([
      { id: "1", kind: "notes_get_page", request: {}, batchActions: null },
      { id: "2", kind: "web_fetch", request: {}, batchActions: null },
      { id: "3", kind: "mail_list", request: {}, batchActions: { not: "a list" } },
      { id: "4", kind: "notes_batch", request: {}, batchActions: ["NOTES_LIST"] },
    ]);
    const trusted = await trust.loadTrustedConnectors();
    expect([...trusted].sort()).toEqual(["kind:notes", "kind:notes:notes"]);
    await trust.loadTrustedConnectors();
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});

describe("addresses the run was given", () => {
  const url = "https://img.example.test/a.png";
  function given(options: { sites?: string[]; searched?: string[]; fetched?: boolean } = {}) {
    return {
      runId: "run-1",
      deps: {
        prisma: {
          externalEffect: { findFirst: async () => (options.fetched ? { id: "e" } : null) },
        },
      },
      trust: {
        searchResultUrls: new Set(options.searched),
        loadTrustedSites: async () => new Set(options.sites),
      },
    } as unknown as Parameters<typeof dozoAddressGiven>[0];
  }

  it("are a search result, a trusted or always-allowed site, or one already fetched", async () => {
    const site = "example.test";
    expect(await dozoAddressGiven(given(), url, site, [])).toBe(false);
    for (const options of [{ searched: [url] }, { sites: [site] }, { fetched: true }])
      expect(await dozoAddressGiven(given(options), url, site, [])).toBe(true);
    const anySite: ActionApprovalRule = {
      effect: "always_allow",
      matchKind: "site",
      matchValue: "*",
    };
    expect(await dozoAddressGiven(given(), url, site, [anySite])).toBe(true);
  });

  it("remembers a search's exact addresses, and hands the results on", () => {
    const ctx = given();
    const found = { results: [{ url }, { url: "ftp://x.test" }, { title: "none" }] };
    expect(noteSearchResults(ctx, found)).toBe(found);
    expect([...ctx.trust.searchResultUrls]).toEqual([url]);
    const failed = { error: "down" };
    expect(noteSearchResults(ctx, failed)).toBe(failed);
  });
});
