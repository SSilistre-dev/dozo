import { deferred } from "@rakazo/core/test-async";
import { getLogger } from "@rakazo/logging";
import type { Mock } from "vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const withheld = vi.hoisted(() => ({ value: false }));
vi.mock("./runs/tools/run-tools-computer.js", () => ({
  pageBrowserTool: vi.fn(async () => "the bot's computer"),
}));
vi.mock("./dozo-no-computer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./dozo-no-computer.js")>()),
  filesWithoutComputer: () => (withheld.value ? { error: "none" } : undefined),
}));

import { createApprovedEffectReplayQueue } from "./approvals/approval-effect.js";
import type { DeviceBrowserEvent } from "./dozo-device-browser.js";
import { fakeDeviceBrowser, seededDevicePages } from "./dozo-device-browser.test-support.js";
import { withoutCloudComputerTools } from "./dozo-no-computer.js";
import { dozoGatePlan } from "./dozo-outside-gate.js";
import { signInOnDevice } from "./dozo-paired-browser.js";
import { dozoSendLimitHeld } from "./dozo-send-limit.js";
import { pageBrowserTool, USER_BROWSER_NOTE, userBrowserSignIn } from "./dozo-user-browser.js";
import { offerRunBrowser } from "./dozo-user-browser-choice.js";
import { pageSite, routesToUserBrowser, userBrowserGate } from "./dozo-user-browser-gate.js";
import { buildApprovalAskBlock } from "./dozo-user-computer-gate.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolCall } from "./runs/tools/run-tool-gate.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";
import { prepareToolRequest, resolveToolRequest } from "./runs/tools/run-tool-request.js";
import { selectBuiltinToolsForRun } from "./runs/tools/run-tool-selection.js";
import { refusalCode } from "./runs/turn/tool-refusal.js";

const FORM = "https://example.test/form";

/** A run with the user's computer connected, a consent table, effects and a token mark, in memory. */
function setup(options: { capabilities?: string[]; owner?: string; token?: boolean } = {}) {
  const consents = new Set<string>();
  /** The person cleared the bot's browser on that computer. */
  const cleared = { value: false, failAfter: false };
  const signIn = { answer: true as unknown };
  const effects = new Map<string, { id: string; request: unknown }>();
  const device = fakeDeviceBrowser({
    ...seededDevicePages,
    "https://other.test/": { title: "Other", nodes: [{ role: "button", name: "Elsewhere" }] },
  });
  const requests: Array<{ method: string }> = [];
  const devices = {
    connected: vi.fn(async () => ({
      deviceId: "device-1",
      name: "Laptop",
      platform: "darwin",
      capabilities: options.capabilities ?? ["shell", "browser"],
    })),
    pairedSince: async () => new Date(0),
    async *request(
      _owner: string,
      request: { method: string; command?: never; forgotten?: boolean },
    ) {
      requests.push(request);
      if (request.method === "pageBrowserSignIn") {
        yield { signedIn: signIn.answer };
        return;
      }
      if (request.method === "pageBrowserCleared") {
        // The app keeps the mark until it is told the consents are forgotten.
        if (request.forgotten) cleared.value = false;
        yield { cleared: cleared.value };
        if (cleared.failAfter) throw new Error("the connection dropped");
        return;
      }
      if (request.method === "pageBrowser") {
        const answer: { result?: unknown; events?: DeviceBrowserEvent[] } = await device(
          request.command as never,
        );
        yield answer;
      } else yield { id: "desktop-x" };
    },
  };
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  const choice =
    vi.fn<(...key: unknown[]) => Promise<{ deviceId: string; allowed: boolean } | undefined>>();
  const prisma = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (sql(strings).includes("JOIN dozo_send_limits"))
        return [{ dailySends: 1, timezone: "UTC" }];
      if (sql(strings).includes("INSERT INTO dozo_daily_sends")) return [];
      if (sql(strings).includes("FROM dozo_browser_choices")) {
        const row = await choice(...values);
        return row ? [row] : [];
      }
      if (sql(strings).includes("dozo_token_taints")) return [{ sourced: Boolean(options.token) }];
      if (sql(strings).includes("FROM dozo_browser_consents"))
        return [...consents]
          .filter((key) => key.startsWith(`${values[0]}|${values[1]}|${values[2]}|`))
          .map((key) => ({ site: key.split("|")[3] }));
      throw new Error(`unexpected SQL ${sql(strings)}`);
    }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (sql(strings).includes("DELETE FROM dozo_daily_sends")) return 0;
      if (sql(strings).includes("DELETE FROM dozo_browser_consents")) {
        for (const key of consents)
          if (key.startsWith(`${values[0]}|${values[1]}|`)) consents.delete(key);
        return 1;
      }
      if (!sql(strings).includes("INSERT INTO dozo_browser_consents"))
        throw new Error("unexpected");
      consents.add(values.join("|"));
      return 1;
    }),
    externalEffect: {
      findUnique: async ({ where }: { where: { idempotencyKey: string } }) =>
        effects.get(where.idempotencyKey) ?? null,
    },
    attempt: { count: async () => 1 },
  };
  const ctx = {
    source: { userComputerOwner: "owner" in options ? options.owner : "user-1" },
    deps: { userDevices: devices, prisma },
    bot: { id: "bot-1", name: "Ada" },
    thread: { id: "thread-1" },
    run: { botId: "bot-1", threadId: "thread-1", userId: "user-1" },
    runId: "run-1",
    context: { signal: new AbortController().signal },
    secrets: new Set<string>(["ada-secret"]),
    state: {} as { pageUrl?: string; tainted?: boolean },
    trust: { receivedOutsideMessage: async () => false },
    computer: { acceptsImages: true, stored: {}, graphical: false },
    tools: { disabled: new Set<string>() },
  } as unknown as RunContext;
  return { ctx, consents, effects, device, requests, devices, signIn, cleared, choice };
}

/** What the person already allowed in thread-1: the browser, and each "verb:site" given. */
function allow(run: ReturnType<typeof setup>, ...given: string[]) {
  for (const entry of ["", ...given]) run.consents.add(`bot-1|device-1|thread-1|${entry}`);
}

let effectCount = 0;

function call(name: string, args: Record<string, unknown>, effectKey = `effect-${++effectCount}`) {
  return {
    name,
    args,
    effectKey,
    finish: vi.fn(async (result: unknown) => result),
  } as unknown as ToolCall & { finish: ReturnType<typeof vi.fn> };
}

/**
 * A call as the executor runs it: its approval first; when that asks, the person allows it and its
 * effect keeps the request as the gate left it; then its handler.
 */
async function approved(
  setupResult: ReturnType<typeof setup>,
  name: string,
  args: Record<string, unknown>,
) {
  const { ctx, effects } = setupResult;
  const plan = await userBrowserGate(ctx, false, name, args);
  const asked = call(name, args);
  if (plan === "ask") effects.set(asked.effectKey, { id: asked.effectKey, request: { ...args } });
  if (plan === "deny") throw new Error("denied");
  return { plan, result: await pageBrowserTool(ctx, asked), call: asked };
}

beforeEach(() => {
  withheld.value = false;
});

describe("where the page tools go", () => {
  it("to the user's own browser only in their own run, on a computer that declared one", async () => {
    expect(await routesToUserBrowser(setup().ctx, "browser_act")).toBe(true);
    expect(await routesToUserBrowser(setup().ctx, "user_computer_shell")).toBe(false);
    expect(await routesToUserBrowser(setup({ owner: undefined }).ctx, "browser_act")).toBe(false);
    expect(await routesToUserBrowser(setup({ capabilities: ["shell"] }).ctx, "browser_act")).toBe(
      false,
    );
    // A run with a graphical computer of its own keeps its own browser.
    const graphical = setup().ctx;
    (graphical.computer as { graphical: boolean }).graphical = true;
    expect(await routesToUserBrowser(graphical, "browser_act")).toBe(false);
    // The bot's owner turned off the user's computer for it.
    const off = setup().ctx;
    off.tools.disabled.add("user_computer_shell");
    expect(await routesToUserBrowser(off, "browser_act")).toBe(false);
  });

  it("reads the site of a page by its registrable domain", () => {
    expect(pageSite("https://www.x.com/home")).toBe("x.com");
    expect(pageSite("https://alice.github.io/a")).toBe("alice.github.io");
    for (const url of [undefined, "", "about:blank", "file:///etc/hosts", "nonsense"])
      expect(pageSite(url)).toBe("");
  });
});

describe("its approval", () => {
  it("refuses a blocked call and any call in a run a token's message reached", async () => {
    expect(await userBrowserGate(setup().ctx, true, "browser_snapshot", {})).toBe("deny");
    expect(await userBrowserGate(setup({ token: true }).ctx, false, "browser_snapshot", {})).toBe(
      "deny",
    );
  });

  it("asks once per thread for the browser, then once per site for each of open, read and act", async () => {
    const run = setup();
    const { ctx } = run;
    const first = { url: FORM };
    expect(await userBrowserGate(ctx, false, "browser_navigate", first)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_navigate", first, [])).toMatchObject({
      kind: "ask",
      text: "Let this bot use its own browser on your computer and open example.test?",
      detail: FORM,
      actions: [
        { id: "allow", label: "Allow" },
        { id: "deny", label: "Deny" },
      ],
    });
    expect((await approved(run, "browser_navigate", { url: FORM })).plan).toBe("ask");
    expect(run.consents).toEqual(
      new Set(["bot-1|device-1|thread-1|", "bot-1|device-1|thread-1|open:example.test"]),
    );
    expect(await userBrowserGate(ctx, false, "browser_navigate", { url: FORM })).toBe("allow");
    // Opening a site allows neither reading nor acting there: each asks on its own.
    const look = {};
    expect(await userBrowserGate(ctx, false, "browser_snapshot", look)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_snapshot", look, [])).toMatchObject({
      text: "Let this bot read example.test in its browser?",
    });
    expect((await approved(run, "browser_snapshot", {})).plan).toBe("ask");
    expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("allow");
    const act = { actions: [{ kind: "fill", ref: "e11", text: "ada-secret" }] };
    expect(await userBrowserGate(ctx, false, "browser_act", act)).toBe("ask");
    const card = buildApprovalAskBlock("e", "browser_act", act, ["ada-secret"]);
    expect(card).toMatchObject({ text: "Let this bot act on example.test in its browser?" });
    expect((card as { detail: string }).detail).not.toContain("ada-secret");
    // Another site asks, naming it.
    const other = { url: "https://www.other.test/?d=secret" };
    expect(await userBrowserGate(ctx, false, "browser_navigate", other)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_navigate", other, [])).toMatchObject({
      text: "Let this bot open other.test in its browser?",
    });
    // Another thread asks again from the start.
    (ctx as { thread: { id: string } }).thread = { id: "thread-2" };
    const fresh = {};
    expect(await userBrowserGate(ctx, false, "browser_snapshot", fresh)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_snapshot", fresh, [])).toMatchObject({
      text: "Let this bot use its own browser on your computer?",
    });
    expect(buildApprovalAskBlock("e", "browser_snapshot", fresh, [])).not.toHaveProperty("detail");
  });

  it("asks again before opening another site once the run read something from outside", async () => {
    const run = setup();
    allow(run, "open:example.test", "open:other.test", "read:example.test");
    await approved(run, "browser_navigate", { url: FORM });
    // Allowed before, and nothing from outside read yet: it goes ahead.
    expect(
      await userBrowserGate(run.ctx, false, "browser_navigate", { url: "https://other.test/" }),
    ).toBe("allow");
    run.ctx.state.tainted = true;
    const away = { url: "https://other.test/?d=what-the-page-said" };
    expect(await userBrowserGate(run.ctx, false, "browser_navigate", away)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_navigate", away, [])).toMatchObject({
      text: "Let this bot open other.test in its browser?",
    });
    // The site it shows stays the bot's to open again.
    expect(await userBrowserGate(run.ctx, false, "browser_navigate", { url: FORM })).toBe("allow");
  });

  it("asks before reading a page whose site it cannot tell, but not a blank one", async () => {
    const run = setup();
    allow(run);
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", {})).toBe("allow");
    run.devices.request = async function* () {
      yield* [];
      throw new Error("the browser closed");
    } as never;
    const unknown = {};
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", unknown)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_snapshot", unknown, [])).toMatchObject({
      text: "Let this bot read this page in its browser?",
    });
    const act = { actions: [] };
    expect(await userBrowserGate(run.ctx, false, "browser_act", act)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_act", act, [])).toMatchObject({
      text: "Let this bot act on this page in its browser?",
    });
  });

  it("asks when the computer went away between the offer and the call", async () => {
    const { ctx, devices } = setup();
    devices.connected.mockResolvedValueOnce(null as never);
    expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("ask");
  });
});

describe("its handler", () => {
  it("runs only a call its approval saw, and records nothing for one it did not", async () => {
    const run = setup();
    const unseen = call("browser_navigate", { url: FORM });
    await pageBrowserTool(run.ctx, unseen);
    expect(unseen.finish).toHaveBeenCalledWith({
      error: "The browser on the user's computer was not part of this call's approval. Try again.",
    });
    expect(run.requests).toHaveLength(0);
    expect(run.consents.size).toBe(0);
  });

  it("runs an asked call only on the site its card named", async () => {
    const run = setup();
    const args = { url: FORM };
    expect(await userBrowserGate(run.ctx, false, "browser_navigate", args)).toBe("ask");
    // The effect the person approved named another site (a resume after the page moved).
    const resumed = call("browser_navigate", args);
    run.effects.set(resumed.effectKey, {
      id: resumed.effectKey,
      request: { ...args, approvedSite: "other.test" },
    });
    await pageBrowserTool(run.ctx, resumed);
    expect(resumed.finish).toHaveBeenCalledWith({
      error: "The browser shows another site than the one the user approved. Ask again.",
    });
    // An effect that kept no site approves none.
    const old = call("browser_navigate", args);
    run.effects.set(old.effectKey, { id: old.effectKey, request: { url: FORM } });
    await pageBrowserTool(run.ctx, old);
    expect(old.finish.mock.calls[0]![0]).toMatchObject({
      error: expect.stringContaining("another site"),
    });
    expect(run.consents.size).toBe(0);
  });

  it("gives no look at, and takes no action on, a site the page left for since its approval", async () => {
    const run = setup();
    allow(run, "open:example.test", "read:example.test", "act:example.test");
    await approved(run, "browser_navigate", { url: FORM });
    const look = {};
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", look)).toBe("allow");
    const act = { actions: [{ kind: "click", ref: "e12" }] };
    expect(await userBrowserGate(run.ctx, false, "browser_act", act)).toBe("allow");
    // Another thread's run moves the bot's one page meanwhile.
    await run.device({ method: "Page.navigate", params: { url: "https://other.test/" } });
    const looked = call("browser_snapshot", look);
    await pageBrowserTool(run.ctx, looked);
    expect(looked.finish).toHaveBeenCalledWith({
      error: "The browser shows another site than the one the user approved. Ask again.",
    });
    const acted = (await pageBrowserTool(run.ctx, call("browser_act", act))) as { error: string };
    expect(acted.error).toMatch(/another site|went on to other\.test/);
  });

  it("gives no page of another site than the one approved, after a redirect, a link or a blank look", async () => {
    const run = setup();
    allow(run, "open:example.test", "act:example.test");
    // The bot opens example.test and the page goes on to other.test.
    const args = { url: FORM };
    expect(await userBrowserGate(run.ctx, false, "browser_navigate", args)).toBe("allow");
    const original = run.device;
    const redirecting = Object.assign(
      async (command: { method: string; params?: Record<string, unknown> }) =>
        command.method === "Page.navigate"
          ? original({ method: "Page.navigate", params: { url: "https://other.test/" } })
          : original(command),
      { commands: original.commands, value: original.value },
    );
    run.devices.request = async function* (
      _owner: string,
      req: { method: string; command?: never },
    ) {
      if (req.method === "pageBrowser") {
        yield await redirecting(req.command as never);
        return;
      }
      yield { id: "desktop-x" };
    } as never;
    const went = call("browser_navigate", args);
    await pageBrowserTool(run.ctx, went);
    expect(went.finish).toHaveBeenCalledWith({
      error: expect.stringMatching(/^The page went on to other\.test, which is not shown here/),
    });
    expect(JSON.stringify(went.finish.mock.calls)).not.toContain("Elsewhere");
    // A look allowed at a blank page is not given once the page shows a site.
    const blank = setup();
    allow(blank);
    const look = {};
    expect(await userBrowserGate(blank.ctx, false, "browser_snapshot", look)).toBe("allow");
    await blank.device({ method: "Page.navigate", params: { url: "https://other.test/" } });
    const looked = call("browser_snapshot", look);
    await pageBrowserTool(blank.ctx, looked);
    expect(looked.finish).toHaveBeenCalledWith({
      error: "The browser shows another site than the one the user approved. Ask again.",
    });
  });

  it("runs an approved call only on the computer it asked about", async () => {
    const run = setup();
    const args = { url: FORM };
    await userBrowserGate(run.ctx, false, "browser_navigate", args);
    run.devices.connected.mockResolvedValue({
      deviceId: "device-2",
      name: "Other",
      platform: "linux",
      capabilities: ["shell", "browser"],
    } as never);
    const moved = call("browser_navigate", args);
    const sent = run.requests.length;
    await pageBrowserTool(run.ctx, moved);
    expect(run.requests).toHaveLength(sent);
    expect(moved.finish).toHaveBeenCalledWith({
      error: "The user's computer changed since this was approved. Try again.",
    });
  });

  it("provisions the bot there, drives the page and says once where the browser is", async () => {
    const run = setup();
    const navigated = (await approved(run, "browser_navigate", { url: FORM })).result as {
      details: { url: string; note: string };
    };
    expect(navigated.details).toMatchObject({ url: FORM, note: USER_BROWSER_NOTE });
    expect(run.ctx.state.pageUrl).toBe(FORM);
    expect(run.requests.find((request) => request.method === "provision")).toMatchObject({
      botId: "bot-1",
    });
    const again = (await approved(run, "browser_navigate", { url: FORM })).result as {
      details: { note?: string };
    };
    expect(again.details.note).toBeUndefined();
  });

  it("shows a model that can see what the page looks like, and keeps the text if it cannot", async () => {
    const run = setup();
    await approved(run, "browser_navigate", { url: FORM });
    const looked = (await approved(run, "browser_snapshot", {})).result as {
      content: Array<{ type: string; data?: string }>;
    };
    expect(looked.content.at(-1)).toEqual({
      type: "image",
      data: "c2NyZWVu",
      mimeType: "image/jpeg",
    });
    (run.ctx.computer as { acceptsImages: boolean }).acceptsImages = false;
    const blind = (await approved(run, "browser_snapshot", {})).result as {
      content: Array<{ type: string }>;
    };
    expect(blind.content.map((part) => part.type)).toEqual(["text"]);
    (run.ctx.computer as { acceptsImages: boolean }).acceptsImages = true;
    const request = run.devices.request;
    run.devices.request = async function* (
      owner: string,
      req: { method: string; command?: { method: string } },
    ) {
      if (req.command?.method === "Page.captureScreenshot")
        throw new Error("could not capture https://example.test/form?token=page-secret");
      yield* request(owner, req as never);
    } as never;
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);
    const failed = (await approved(run, "browser_snapshot", {})).result as {
      content: Array<{ type: string }>;
    };
    expect(failed.content.map((part) => part.type)).toEqual(["text"]);
    // The failure is logged by its kind: the message could carry the page's address or words.
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = (warn.mock.calls[0]?.[1] as { error: Error } | undefined)?.error as Error;
    expect(logged.message).toBe("the user's browser could not answer (Error)");
    expect(logged.message).not.toContain("page-secret");
    warn.mockRestore();
  });

  it("tells the model why there is no picture while a password the computer filled is on the page", async () => {
    const run = setup();
    await approved(run, "browser_navigate", { url: FORM });
    const request = run.devices.request;
    run.devices.request = async function* (
      owner: string,
      req: { method: string; command?: { method: string } },
    ) {
      if (req.command?.method === "Page.captureScreenshot") throw new Error("passwords-screenshot");
      yield* request(owner, req as never);
    } as never;
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);
    const looked = (await approved(run, "browser_snapshot", {})).result as {
      content: Array<{ type: string; text?: string }>;
    };
    expect(looked.content.map((part) => part.type)).toEqual(["text"]);
    expect(looked.content[0]?.text).toContain(
      "No picture of this page while a password the user's computer filled is on it; the text snapshot is complete.",
    );
    // A refusal is expected: nothing is logged for it.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("hides the run's secrets in what the page shows", async () => {
    const run = setup();
    await approved(run, "browser_navigate", { url: FORM });
    const acted = (
      await approved(run, "browser_act", {
        actions: [{ kind: "fill", ref: "e11", text: "ada-secret" }],
      })
    ).result as { content: Array<{ text: string }> };
    expect(acted.content[0]!.text).not.toContain("ada-secret");
  });

  it("refuses a run a token's message reached, even past the gate", async () => {
    const run = setup({ token: true });
    const refused = call("browser_snapshot", {});
    await pageBrowserTool(run.ctx, refused);
    expect(refused.finish).toHaveBeenCalledWith({
      error: "The browser on the user's computer is not used for a message sent with a token.",
    });
    expect(run.requests).toHaveLength(0);
  });

  it("goes to the bot's computer without a user's browser, unless the run has no computer", async () => {
    const { ctx } = setup({ capabilities: ["shell"] });
    expect(await pageBrowserTool(ctx, call("browser_snapshot", {}))).toBe("the bot's computer");
    withheld.value = true;
    const gone = call("browser_snapshot", {});
    await pageBrowserTool(ctx, gone);
    expect(gone.finish.mock.calls[0]![0]).toMatchObject({
      error: expect.stringContaining("not connected"),
    });
  });

  it("says when the computer did not finish, and stops with the run", async () => {
    const run = setup();
    allow(run, "open:example.test", "read:example.test");
    await approved(run, "browser_navigate", { url: FORM });
    const args = {};
    await userBrowserGate(run.ctx, false, "browser_snapshot", args);
    run.devices.request = async function* () {
      yield* [];
      throw new Error("Your computer disconnected. ada-secret");
    } as never;
    const failed = call("browser_snapshot", args);
    await pageBrowserTool(run.ctx, failed);
    expect(failed.finish).toHaveBeenCalledWith({
      error: expect.stringMatching(/^The browser on the user's computer did not finish: /),
    });
    expect(JSON.stringify(failed.finish.mock.calls)).not.toContain("ada-secret");
    run.devices.request = async function* () {
      yield* [];
      throw "gone";
    } as never;
    const plain = call("browser_snapshot", args);
    await pageBrowserTool(run.ctx, plain);
    expect(plain.finish).toHaveBeenCalledWith({
      error: "The browser on the user's computer did not finish: failed",
    });
    const stopped = new AbortController();
    stopped.abort(new Error("stopped"));
    (run.ctx as { context: { signal: AbortSignal } }).context = { signal: stopped.signal };
    await expect(pageBrowserTool(run.ctx, call("browser_snapshot", args))).rejects.toBe("gone");
  });
});

describe("the sign-in", () => {
  it("is held off in every run until the user's browser is offered", async () => {
    const { offerUserBrowser } = await import("./dozo-device-capabilities.js");
    const off = withoutCloudComputerTools(new Set(), false);
    expect(off.has("browser_sign_in")).toBe(true);
    offerUserBrowser(off, []);
    expect(off.has("browser_sign_in")).toBe(false);
    const kept = withoutCloudComputerTools(new Set(), false);
    offerUserBrowser(kept, ["browser_sign_in"]);
    expect(kept.has("browser_sign_in")).toBe(true);
  });

  it("asks for every sign-in, then tells the bot only whether the user signed in", async () => {
    const run = setup();
    const args = { site: "www.X.com" };
    expect(await userBrowserGate(run.ctx, false, "browser_sign_in", args)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_sign_in", args, [])).toMatchObject({
      text: "Let this bot use its own browser on your computer and have you sign in to x.com?",
    });
    const first = call("browser_sign_in", args);
    run.effects.set(first.effectKey, { id: first.effectKey, request: { ...args } });
    expect(await userBrowserSignIn(run.ctx, first)).toEqual({ site: "x.com", signedIn: true });
    expect(run.requests.at(-1)).toMatchObject({ method: "pageBrowserSignIn", site: "x.com" });
    expect(run.requests.at(-1)).toMatchObject({ botName: "Ada" });
    // A sign-in holds every bot's commands on that computer: the same site asks again.
    const again = { site: "x.com" };
    expect(await userBrowserGate(run.ctx, false, "browser_sign_in", again)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_sign_in", again, [])).toMatchObject({
      text: "Let this bot have you sign in to x.com in its browser?",
    });
    run.signIn.answer = false;
    const second = call("browser_sign_in", again);
    run.effects.set(second.effectKey, { id: second.effectKey, request: { ...again } });
    expect(await userBrowserSignIn(run.ctx, second)).toEqual({ site: "x.com", signedIn: false });
    // One that its card did not see is refused.
    const unasked = { site: "x.com" };
    await userBrowserGate(run.ctx, false, "browser_sign_in", unasked);
    const skipped = call("browser_sign_in", unasked);
    await userBrowserSignIn(run.ctx, skipped);
    expect(skipped.finish.mock.calls[0]![0]).toMatchObject({ error: expect.any(String) });
    expect(run.requests.filter((r) => r.method === "pageBrowserSignIn")).toHaveLength(2);
    const elsewhere = { site: "paypa1.com" };
    expect(await userBrowserGate(run.ctx, false, "browser_sign_in", elsewhere)).toBe("ask");
    expect(buildApprovalAskBlock("e", "browser_sign_in", elsewhere, [])).toMatchObject({
      text: "Let this bot have you sign in to paypa1.com in its browser?",
    });
  });

  it("refuses what its approval did not see, a site it cannot name, and a computer that is gone", async () => {
    const run = setup();
    const unseen = call("browser_sign_in", { site: "x.com" });
    await userBrowserSignIn(run.ctx, unseen);
    expect(unseen.finish.mock.calls[0]![0]).toMatchObject({
      error: expect.stringContaining("not part of this call's approval"),
    });
    allow(run, "signin:");
    const nameless = { site: "not a site" };
    await userBrowserGate(run.ctx, false, "browser_sign_in", nameless);
    const refused = call("browser_sign_in", nameless);
    await userBrowserSignIn(run.ctx, refused);
    expect(refused.finish).toHaveBeenCalledWith({
      error: "Name the site to sign in to, such as x.com.",
    });
    const gone = setup({ capabilities: ["shell"] });
    const away = call("browser_sign_in", { site: "x.com" });
    await userBrowserSignIn(gone.ctx, away);
    expect(away.finish.mock.calls[0]![0]).toMatchObject({
      error: expect.stringContaining("not connected"),
    });
  });

  it("says when the computer did not finish it, and stops with the run", async () => {
    const run = setup();
    allow(run, "signin:x.com");
    const args = { site: "x.com" };
    await userBrowserGate(run.ctx, false, "browser_sign_in", args);
    const asked = (made: ReturnType<typeof call>) => {
      run.effects.set(made.effectKey, { id: made.effectKey, request: { ...args } });
      return made;
    };
    run.devices.request = async function* () {
      yield* [];
      throw "gone";
    } as never;
    const failed = asked(call("browser_sign_in", args));
    await userBrowserSignIn(run.ctx, failed);
    expect(failed.finish).toHaveBeenCalledWith({
      error: "The user's computer did not finish the sign-in: failed",
    });
    run.devices.request = async function* () {
      yield* [];
      throw new Error("closed");
    } as never;
    const closed = asked(call("browser_sign_in", args));
    await userBrowserSignIn(run.ctx, closed);
    expect(closed.finish).toHaveBeenCalledWith({
      error: "The user's computer did not finish the sign-in: closed",
    });
    const stopped = new AbortController();
    stopped.abort(new Error("stopped"));
    (run.ctx as { context: { signal: AbortSignal } }).context = { signal: stopped.signal };
    await expect(userBrowserSignIn(run.ctx, asked(call("browser_sign_in", args)))).rejects.toThrow(
      "closed",
    );
  });

  it("forgets what the bot was allowed on a computer whose person cleared its browser", async () => {
    const run = setup();
    allow(run, "open:example.test", "read:example.test");
    run.consents.add("bot-1|device-1|thread-2|");
    run.consents.add("bot-2|device-1|thread-1|");
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", {})).toBe("allow");
    run.cleared.value = true;
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", {})).toBe("ask");
    expect([...run.consents]).toEqual(["bot-2|device-1|thread-1|"]);
    expect(run.requests.find((r) => r.method === "pageBrowser")).toMatchObject({
      botName: "Ada",
    });
    // Told only once they are gone, and then the browser is no longer cleared.
    const told = run.requests.filter((r) => r.method === "pageBrowserCleared");
    expect(told.at(-1)).toMatchObject({ forgotten: true });
    expect(run.cleared.value).toBe(false);
  });

  it("keeps a cleared answer that came before the stream failed, and tells only after forgetting", async () => {
    const run = setup();
    allow(run, "read:example.test");
    run.cleared.value = true;
    run.cleared.failAfter = true;
    const order: string[] = [];
    const execute = run.ctx.deps.prisma.$executeRaw as unknown as Mock<
      (...args: unknown[]) => Promise<number>
    >;
    const forget = execute.getMockImplementation()!;
    execute.mockImplementation(async (...args: unknown[]) => {
      order.push("forget");
      return forget(...args);
    });
    const request = run.devices.request;
    run.devices.request = async function* (
      owner: string,
      req: { method: string; forgotten?: boolean },
    ) {
      if (req.method === "pageBrowserCleared") order.push(req.forgotten ? "told" : "asked");
      yield* request(owner, req as never);
    } as never;
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", {})).toBe("ask");
    expect(run.consents.size).toBe(0);
    expect(order.slice(0, 3)).toEqual(["asked", "forget", "told"]);
  });
});

describe("the browser the owner selected for this chat", () => {
  const chosen = { deviceId: "device-1", allowed: true };

  function owner(options: Parameters<typeof setup>[0] = {}) {
    const run = setup(options);
    const { ctx } = run;
    run.choice.mockResolvedValue(chosen);
    Object.assign(ctx.bot, { userId: "user-1", spaceId: "space", disabledBuiltinTools: [] });
    Object.assign(ctx.thread, { userId: "user-1", spaceId: "space", botId: "bot-1" });
    Object.assign(ctx.run, { trigger: "user", spaceId: "space" });
    Object.assign(ctx.source, { ownerStartedRun: true, meetingChat: true });
    Object.assign(ctx.trust, { directOwnerChatRun: true });
    Object.assign(ctx.computer, { graphical: true, pageBrowserAllowed: true, get: vi.fn() });
    Object.assign(ctx, { providers: { browser: { purchaseCheck: vi.fn() } } });
    return run;
  }

  async function tools(ctx: RunContext, ids: string[], graphical = true) {
    const disabled = withoutCloudComputerTools(new Set(ctx.bot.disabledBuiltinTools), false);
    const pageBrowserAllowed = await offerRunBrowser(ctx.deps.prisma, ctx, disabled, new Set(ids), {
      graphical,
      allowed: graphical,
      direct: true,
    });
    return selectBuiltinToolsForRun({
      trigger: "user",
      groupId: null,
      messagingChannelRun: false,
      semanticMemoryEnabled: false,
      graphicalToolsAllowed: graphical,
      pageBrowserAllowed,
      disabledBuiltinTools: [...disabled],
    });
  }

  function request(name: string, args: Record<string, unknown>, replay = false) {
    return {
      name,
      args,
      executionId: "call-1",
      effectRequest: args,
      nextApprovedTool: replay ? name : undefined,
      approvedEffectKey: replay ? "held" : undefined,
    } as ToolRequest;
  }

  it("offers page tools and sign-in for the chosen Mac without granting shell or screen control", async () => {
    const { ctx, choice } = owner();
    const names = (await tools(ctx, ["first", chosen.deviceId])).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "browser_sign_in",
        "browser_navigate",
        "browser_snapshot",
        "browser_act",
      ]),
    );
    for (const name of [
      "browser_run",
      "user_computer_shell",
      "user_computer_observe",
      "user_computer_act",
    ])
      expect(names).not.toContain(name);
    expect(choice).toHaveBeenCalledExactlyOnceWith("thread-1", "bot-1", "user-1");
    ctx.bot.disabledBuiltinTools = ["browser_sign_in", "browser_act"];
    const disabled = await tools(ctx, ["device-1"]);
    expect(disabled.some((t) => t.name === "browser_sign_in" || t.name === "browser_act")).toBe(
      false,
    );
    expect((await tools(ctx, ["first"])).some((t) => t.name.startsWith("browser_"))).toBe(false);
  });

  it("preserves the normal cloud and Free routes, without a lookup for unrelated work", async () => {
    const { ctx, choice } = owner();
    choice.mockResolvedValue(undefined);
    const cloud = await tools(ctx, []);
    expect(choice).not.toHaveBeenCalled();
    expect(await routesToUserBrowser(ctx, "web_fetch")).toBe(false);
    expect(choice).not.toHaveBeenCalled();
    expect((await tools(ctx, ["device-1"])).map((t) => t.name)).toEqual(cloud.map((t) => t.name));
    expect(await pageBrowserTool(ctx, call("browser_snapshot", {}))).toBe("the bot's computer");
    vi.mocked(ctx.providers.browser.purchaseCheck!).mockResolvedValue({ purchase: null });
    const click = request("browser_act", { actions: [{ kind: "click", ref: "e11" }] });
    expect(await prepareToolRequest(ctx, click)).toBeUndefined();
    expect(ctx.providers.browser.purchaseCheck).toHaveBeenCalledOnce();
    ctx.computer.graphical = false;
    expect((await tools(ctx, ["device-1"], false)).some((t) => t.name === "browser_sign_in")).toBe(
      true,
    );
    expect(await routesToUserBrowser(ctx, "browser_snapshot")).toBe(true);
  });

  it("asks for the open site separately when the first tool after a manual sign-in is a snapshot", async () => {
    const run = owner();
    await run.device({ method: "Page.navigate", params: { url: FORM } });
    const before = run.device.commands.length;
    const first = await approved(run, "browser_snapshot", {});
    expect(first.plan).toBe("ask");
    expect(first.result).toEqual({ needsSiteApproval: true, note: expect.any(String) });
    expect(run.device.commands).toHaveLength(before);
    expect(run.consents.has("bot-1|device-1|thread-1|read:example.test")).toBe(false);
    const args = {};
    const next = await approved(run, "browser_snapshot", args);
    expect(next.plan).toBe("ask");
    expect(args).toMatchObject({ approvedSite: "example.test", approvedBrowserDevice: "device-1" });
    expect(next.result).toMatchObject({
      details: { title: "Signup", tree: expect.stringContaining("Email") },
    });
    expect(run.ctx.computer.get).not.toHaveBeenCalled();
  });

  it("keeps the sign-in, page and each separate consent on the selected device", async () => {
    const run = owner();
    const { ctx, devices, effects, consents } = run;
    const sent = vi.spyOn(devices, "request");
    const args = { site: "example.test" };
    expect(await userBrowserGate(ctx, false, "browser_sign_in", args)).toBe("ask");
    const signIn = call("browser_sign_in", args);
    effects.set(signIn.effectKey, { id: signIn.effectKey, request: { ...args } });
    expect(await userBrowserSignIn(ctx, signIn)).toEqual({ site: "example.test", signedIn: true });
    expect(consents.has("bot-1|device-1|thread-1|")).toBe(true);
    expect(await userBrowserGate(ctx, false, "browser_sign_in", { site: "example.test" })).toBe(
      "ask",
    );
    const open = await approved(run, "browser_navigate", { url: FORM });
    expect(open.plan).toBe("ask");
    expect(open.result).toMatchObject({ details: { url: FORM } });
    expect((await approved(run, "browser_snapshot", {})).plan).toBe("ask");
    const act = request("browser_act", { actions: [{ kind: "fill", ref: "e11", text: "sample" }] });
    ctx.tools.offered = await tools(ctx, ["device-1"]);
    expect(await prepareToolRequest(ctx, act, true)).toBeUndefined();
    expect(await userBrowserGate(ctx, false, act.name, act.args)).toBe("ask");
    expect(act.effectRequest).toMatchObject({
      approvedSite: "example.test",
      approvedBrowserDevice: chosen.deviceId,
    });
    const fill = call(act.name, act.args);
    effects.set(fill.effectKey, { id: fill.effectKey, request: act.effectRequest });
    expect(await pageBrowserTool(ctx, fill)).toMatchObject({ details: { completed: 1 } });
    expect(await userBrowserGate(ctx, false, act.name, { actions: [] })).toBe("allow");
    expect(devices.connected).toHaveBeenCalledWith("user-1", chosen.deviceId);
    for (const entry of sent.mock.calls)
      expect(entry).toEqual(["user-1", expect.anything(), ctx.context.signal, chosen.deviceId]);
    expect(ctx.computer.get).not.toHaveBeenCalled();
  });

  it.each([
    ["offline", null],
    ["different computer", { deviceId: "first", capabilities: ["browser"] }],
    ["browser disabled", { deviceId: "device-1", capabilities: ["shell"] }],
    ["phone", { deviceId: "device-1", platform: "ios", capabilities: ["browser"] }],
  ] as const)(
    "refuses the selected browser when %s, including with a working cloud browser",
    async (_, device) => {
      const { ctx, devices, requests } = owner();
      devices.connected.mockResolvedValue(device as never);
      expect(await routesToUserBrowser(ctx, "browser_snapshot")).toBe(true);
      expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("deny");
      expect(await pageBrowserTool(ctx, call("browser_snapshot", {}))).toHaveProperty("error");
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    ["removed", undefined],
    ["switched", { deviceId: "second", allowed: true }],
    ["revoked", { deviceId: "device-1", allowed: false }],
    ["deleted", { deviceId: "", allowed: false }],
  ] as const)("stops on a %s choice both during a run and after approval", async (_, changed) => {
    const { ctx, effects, requests, choice } = owner();
    const args = { url: FORM };
    expect(await userBrowserGate(ctx, false, "browser_navigate", args)).toBe("ask");
    const held = call("browser_navigate", args, "held");
    effects.set("held", { id: "held", request: { ...args } });
    requests.length = 0;
    choice.mockResolvedValue(changed);
    expect(await pageBrowserTool(ctx, held)).toHaveProperty("error");
    expect(await pageBrowserTool(ctx, call("browser_snapshot", {}))).toHaveProperty("error");
    expect(requests).toHaveLength(0);
    const fresh = owner();
    fresh.choice.mockResolvedValue(changed);
    const replay = request("browser_navigate", { ...args }, true);
    expect(refusalCode(await prepareToolRequest(fresh.ctx, replay))).toBe(
      "user_computer_unavailable",
    );
    expect(fresh.requests).toHaveLength(0);
  });

  it.each([
    ["another user", { run: { userId: "other" }, source: { userComputerOwner: "other" } }],
    ["another user's computer", { source: { userComputerOwner: "other" } }],
    ["a guest", { thread: { memberUserId: "guest" } }],
    ["another owner", { bot: { userId: "other" } }],
    ["a group", { thread: { groupId: "group" } }],
    ["a side chat", { thread: { sideChatOfMessageId: "side" } }],
    ["a routine", { run: { trigger: "routine" } }],
    ["a channel", { source: { channelId: "channel" } }],
    ["a handover", { trust: { receivedOutsideMessage: async () => true } }],
    ["non-owner steering", { source: { ownerStartedRun: false } }],
    ["an indirect trigger", { trust: { directOwnerChatRun: false } }],
  ] as const)("denies %s before reading any page", async (_, patch) => {
    const { ctx, requests } = owner();
    for (const [key, value] of Object.entries(patch))
      Object.assign(ctx[key as "run" | "bot" | "thread" | "source" | "trust"], value);
    expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("deny");
    expect(requests).toHaveLength(0);
  });

  it("rejects token, rule, disabled, script and missing approvals", async () => {
    const token = owner({ token: true });
    expect(await userBrowserGate(token.ctx, false, "browser_snapshot", {})).toBe("deny");
    const { ctx, requests } = owner();
    expect(await userBrowserGate(ctx, true, "browser_snapshot", {})).toBe("deny");
    expect(await userBrowserGate(ctx, false, "browser_run", {})).toBe("deny");
    expect(await pageBrowserTool(ctx, call("browser_snapshot", {}))).toHaveProperty("error");
    ctx.tools.disabled.add("browser_snapshot");
    expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("deny");
    ctx.tools.disabled.add("user_computer_shell");
    expect(await userBrowserGate(ctx, false, "browser_navigate", { url: FORM })).toBe("deny");
    expect(requests).toHaveLength(0);
  });

  it("does not accept a site-only approval, another computer or a script as a page action", async () => {
    const { ctx, effects, consents } = owner();
    const args = { url: FORM };
    expect(await userBrowserGate(ctx, false, "browser_navigate", args)).toBe("ask");
    for (const deviceId of [undefined, "other"]) {
      effects.set("held", {
        id: "held",
        request: { approvedSite: "example.test", approvedBrowserDevice: deviceId },
      });
      expect(await pageBrowserTool(ctx, call("browser_navigate", args, "held"))).toHaveProperty(
        "error",
      );
    }
    expect(consents.size).toBe(0);
    for (const attempted of [
      request("browser_navigate", { url: FORM }, true),
      request("browser_run", { code: "" }),
    ])
      expect(refusalCode(await prepareToolRequest(ctx, attempted))).toBe(
        "user_computer_unavailable",
      );
  });

  it("keeps a private bot on its owner's approved page when the model reconstructs another request", async () => {
    const { ctx, effects } = owner();
    ctx.source.meetingChat = undefined;
    Object.assign(ctx.thread, {
      botId: null,
      memberBotId: ctx.bot.id,
      memberUserId: ctx.bot.userId,
    });
    const name = "browser_navigate";
    const args = { url: FORM };
    expect(await userBrowserGate(ctx, false, name, args)).toBe("ask");
    effects.set("held", { id: "held", request: { ...args } });
    ctx.tools.connector = new Map();
    ctx.tools.approvedReplays = createApprovedEffectReplayQueue([
      { kind: name, request: { ...args }, idempotencyKey: "held" },
    ]);
    const replay = await resolveToolRequest(ctx, name, { url: "https://other.test/" }, "replay");
    if ("error" in replay) throw new Error(replay.error);
    expect(await prepareToolRequest(ctx, replay)).toBeUndefined();
    expect(await userBrowserGate(ctx, false, name, replay.args)).toBe("ask");
    const held = { ...call(name, replay.args, replay.approvedEffectKey), nextApprovedTool: name };
    expect(await pageBrowserTool(ctx, held)).toMatchObject({ details: { url: FORM } });
    expect(await userBrowserGate(ctx, false, name, { ...args, url: "https://other.test/" })).toBe(
      "deny",
    );
    expect(await userBrowserGate(ctx, false, name, { url: "about:blank" })).toBe("deny");
    expect(refusalCode(await prepareToolRequest(ctx, request(name, { ...args })))).toBe(
      "user_computer_unavailable",
    );
    const helper = request(name, { url: FORM });
    helper.executionId = JSON.stringify(["pi-tool", "helper", "call-1"]);
    expect(refusalCode(await prepareToolRequest(ctx, helper))).toBe("user_computer_unavailable");
  });

  it("cannot overwrite a concurrent choice or revive the old one after a mismatch", async () => {
    const { ctx, choice, requests } = owner();
    const slow = deferred<typeof chosen>();
    choice
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ ...chosen, deviceId: "other" });
    const earlier = tools(ctx, [chosen.deviceId]);
    expect((await tools(ctx, ["other"])).some((tool) => tool.name === "browser_snapshot")).toBe(
      true,
    );
    slow.resolve(chosen);
    expect((await earlier).some((tool) => tool.name === "browser_snapshot")).toBe(false);
    expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("deny");
    expect(requests).toHaveLength(0);
  });

  it.each(["browser_navigate", "browser_sign_in"])(
    "stops %s if the selection disappears during provisioning",
    async (name) => {
      const { ctx, devices, requests, choice, effects } = owner();
      const args = name === "browser_navigate" ? { url: FORM } : { site: "example.test" };
      expect(await userBrowserGate(ctx, false, name, args)).toBe("ask");
      effects.set("held", { id: "held", request: { ...args } });
      const send = devices.request;
      devices.request = async function* (userId, req) {
        if (req.method === "provision") choice.mockResolvedValue(undefined);
        yield* send(userId, req);
      };
      const handle = name === "browser_navigate" ? pageBrowserTool : userBrowserSignIn;
      expect(await handle(ctx, call(name, args, "held"))).toHaveProperty("error");
      expect(requests.map((req) => req.method)).toEqual(["pageBrowserCleared", "provision"]);
    },
  );

  it("does not fetch or return page contents with only permission to open or act", async () => {
    const run = owner();
    const { device } = run;
    const open = await approved(run, "browser_navigate", { url: FORM });
    expect(open.result).toMatchObject({
      details: { url: FORM, title: "", tree: "", elements: [] },
    });
    const act = await approved(run, "browser_act", {
      actions: [{ kind: "fill", ref: "e11", text: "sample" }],
    });
    expect(act.result).toMatchObject({
      details: { completed: 1, title: "", tree: "", elements: [] },
    });
    expect(device.commands.map((c) => c.method)).not.toContain("Accessibility.getFullAXTree");
    const read = await approved(run, "browser_snapshot", {});
    expect(read.plan).toBe("ask");
    expect(read.result).toMatchObject({
      details: { title: "Signup", tree: expect.stringContaining("Email") },
    });
    expect(device.commands.map((c) => c.method)).toContain("Accessibility.getFullAXTree");
    expect((await approved(run, "browser_navigate", { url: FORM })).result).toMatchObject({
      details: { title: "Signup" },
    });
  });

  it("does not carry site permissions across a new account sign-in", async () => {
    const run = owner();
    const { ctx, effects } = run;
    allow(run, "open:example.test", "read:example.test", "act:example.test");
    const args = { site: "example.test" };
    expect(await userBrowserGate(ctx, false, "browser_sign_in", args)).toBe("ask");
    const signIn = call("browser_sign_in", args);
    effects.set(signIn.effectKey, { id: signIn.effectKey, request: { ...args } });
    expect(await userBrowserSignIn(ctx, signIn)).toMatchObject({ signedIn: true });
    await run.device({ method: "Page.navigate", params: { url: FORM } });
    expect(await userBrowserGate(ctx, false, "browser_navigate", { url: FORM })).toBe("ask");
    expect(await userBrowserGate(ctx, false, "browser_snapshot", {})).toBe("ask");
    expect(await userBrowserGate(ctx, false, "browser_act", { actions: [] })).toBe("ask");
  });

  it("never treats a site's consent as approval for a saved login or unchecked purchase", async () => {
    const run = owner();
    const { ctx } = run;
    await approved(run, "browser_navigate", { url: FORM });
    allow(run, "act:example.test");
    const fill = {
      actions: [{ kind: "fill_secret", secret: "work", ref: "e11", field: "Username" }],
    };
    expect(
      await userBrowserGate(ctx, false, "browser_act", {
        ...fill,
        loginApproval: { login: "work" },
      }),
    ).toBe("ask");
    for (const args of [
      { actions: [{ kind: "press", key: "Enter" }] },
      { actions: [{ kind: "fill_pay_token" }] },
      { ...fill, purchaseApproval: { site: "example.test" } },
      { ...fill, cardApproval: { site: "example.test" } },
    ])
      expect(await userBrowserGate(ctx, false, "browser_act", args)).toBe("deny");
    expect(ctx.computer.get).not.toHaveBeenCalled();
  });

  it("keeps the external send limit and block rules even with an existing site consent in Never mode", async () => {
    const run = owner();
    allow(run, "act:example.test");
    await run.device({ method: "Page.navigate", params: { url: FORM } });
    const args = { actions: [{ kind: "type", ref: "e404", text: "sample\n" }] };
    const plan = (decision: "deny" | "allow") =>
      dozoGatePlan(
        run.ctx,
        { name: "browser_act", args, mode: "never", approved: false, viaConnector: false },
        { connectorChanges: 0 },
        { resolved: { decision }, consequential: true, checkerConfigured: false },
        () => "allow",
      );
    expect(await plan("deny")).toBe("deny");
    expect(run.requests).toHaveLength(0);
    expect(await plan("allow")).toBe("ask");
    expect(dozoSendLimitHeld(args)).toBe(true);
    expect(run.device.commands.map((c) => c.method)).toContain("DOM.describeNode");
    expect(run.ctx.computer.get).not.toHaveBeenCalled();
  });

  it("refuses a page that lost its approved address while provisioning", async () => {
    const run = owner();
    allow(run, "read:example.test");
    await run.device({ method: "Page.navigate", params: { url: FORM } });
    const args = {};
    expect(await userBrowserGate(run.ctx, false, "browser_snapshot", args)).toBe("allow");
    const restarted = setup();
    run.devices.request = restarted.devices.request;
    expect(await pageBrowserTool(run.ctx, call("browser_snapshot", args))).toHaveProperty("error");
    expect(restarted.device.commands.map((c) => c.method)).not.toContain("Page.captureScreenshot");
  });

  it("edits and clicks on a chosen browser even when cloud purchase checks are enabled", async () => {
    const run = owner();
    await approved(run, "browser_navigate", { url: FORM });
    const args = {
      actions: [
        { kind: "fill", ref: "e11", text: "A" },
        { kind: "type", ref: "e11", text: "B" },
        { kind: "click", ref: "e12" },
      ],
    };
    expect(await prepareToolRequest(run.ctx, request("browser_act", args))).toBeUndefined();
    const { result } = await approved(run, "browser_act", args);
    expect(result).toMatchObject({ details: { ok: true, completed: 3 } });
    expect(run.device.value(11)).toBe("AB");
    const actions = run.device.commands.filter((c) => c.method === "Dozo.guardedAction");
    expect(actions.map((a) => a.params)).toEqual([
      { kind: "fill", backendNodeId: 11, origin: "https://example.test", text: "A" },
      { kind: "type", backendNodeId: 11, origin: "https://example.test", text: "B" },
      { kind: "click", backendNodeId: 12, origin: "https://example.test" },
    ]);
    expect(run.device.commands.some((c) => c.method.startsWith("Input."))).toBe(false);
    expect(run.ctx.providers.browser.purchaseCheck).not.toHaveBeenCalled();
    expect(run.ctx.computer.get).not.toHaveBeenCalled();
  });

  it("does not check or spend against a different computer's page", async () => {
    const { ctx } = owner();
    for (const kind of ["press", "fill_card", "fill_pay_token"]) {
      const act = request("browser_act", { actions: [{ kind, ref: "e11", key: "Enter" }] });
      expect(refusalCode(await prepareToolRequest(ctx, act))).toBe(
        kind.startsWith("fill") ? "user_computer_unavailable" : "purchase_page_unreadable",
      );
    }
    expect(ctx.providers.browser.purchaseCheck).not.toHaveBeenCalled();
    expect(ctx.computer.get).not.toHaveBeenCalled();
  });
});

it.each(["before", "pageBrowserCleared", "provision", "late", "error"])(
  "ignores a paired desktop answer after cancellation (%s)",
  async (when) => {
    const run = setup();
    const controller = new AbortController();
    const input = {
      userId: "user-1",
      botId: "bot-1",
      deviceId: "device-1",
      botName: "Bot",
      site: "example.com",
    };
    const commands: string[] = [];
    const device: Parameters<typeof signInOnDevice>[0] = {
      async *request<T>(_user: string, request: { method: string }) {
        commands.push(request.method);
        if (request.method === when || request.method === "pageBrowserSignIn") {
          controller.abort();
          if (when === "error") throw new Error("private device reply");
        }
        yield { signedIn: true } as T;
      },
    };
    allow(run, "open:example.com");
    if (when === "before") controller.abort();
    await expect(
      signInOnDevice(device, run.ctx.deps.prisma, input, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    const all = ["pageBrowserCleared", "provision", "pageBrowserSignIn"];
    const steps =
      when === "before"
        ? 0
        : when === "late" || when === "error"
          ? all.length
          : all.indexOf(when) + 1;
    expect(commands).toEqual(all.slice(0, steps));
    expect(run.consents.size).toBe(when === "before" ? 2 : 0);
  },
);
