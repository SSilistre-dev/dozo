import { createRouterClient } from "@orpc/server";
import { setBrowserChoice } from "@rakazo/adapters";
import { describe, expect, it } from "vitest";
import { pairedBrowserOptions, pairedBrowserRoutes } from "./dozo-paired-sign-in.js";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";

const laptop = { deviceId: "laptop", name: "Notebook", platform: "darwin", connected: true };
const input = { botId: "bot", deviceId: laptop.deviceId, site: "example.com" };

function setup() {
  const actor = {
    userId: "owner",
    email: "ada@example.test",
    spaceId: "home",
    isDeploymentOwner: false,
  };
  const state = {
    pair: true,
    shared: false,
    authorized: true,
    busy: false,
    allowed: true,
    signedIn: true as unknown,
    link: { ...laptop, capabilities: ["browser"] },
    revokedOnDone: false,
    signedOutOnDone: false,
    failed: false,
    cancelRequest: false,
    cancelOnWrite: false,
    listFailed: false,
    selected: undefined as string | undefined,
  };
  const bot = {
    id: "bot",
    name: "Scout",
    spaceId: "home",
    userId: "owner",
    disabledBuiltinTools: [] as string[],
    conversationMode: "shared",
    thread: { id: "main", memberUserId: null as string | null },
  };
  const requests: unknown[] = [];
  const controller = new AbortController();
  const session = {
    signal: controller.signal,
    actor,
    sessionId: "session",
    browserSessionCookie: "test-only",
    stillAuthorized: async () => state.authorized,
  };
  const devices = {
    list: async () => {
      if (state.listFailed) throw new Error("offline");
      return [
        laptop,
        { deviceId: "offline", connected: false },
        { deviceId: "shell", connected: true },
      ];
    },
    pairedSince: async (user: string, id: string) =>
      state.pair && user === "owner" && id === "laptop" ? new Date(0) : null,
    connected: async (user: string, id: string) =>
      user === "owner" && id === "laptop" && state.link.connected ? state.link : null,
    async *request(user: string, action: { method: string }, _signal: AbortSignal, id: string) {
      requests.push({ user, id, ...action });
      if (action.method === "pageBrowserSignIn") {
        if (state.revokedOnDone) state.link.connected = false;
        if (state.signedOutOnDone) state.authorized = false;
        if (state.cancelRequest) {
          controller.abort();
          throw controller.signal.reason;
        }
        if (state.failed) throw new Error("details from the device");
        yield { signedIn: state.signedIn };
      } else yield {};
    },
  };
  const prisma = {
    spaceMember: { count: async () => (state.shared ? 2 : 1) },
    $transaction: async (work: (tx: unknown) => Promise<void>) => {
      const before = state.selected;
      try {
        await work(prisma);
      } catch (error) {
        state.selected = before;
        throw error;
      }
    },
    $queryRaw: async (sql: TemplateStringsArray) => {
      const query = sql.join("?");
      if (query.includes("dozo_browser_choices"))
        return state.selected ? [{ deviceId: state.selected, allowed: state.allowed }] : [];
      if (query.includes('"leases"')) return state.busy ? [] : [{ fence: 1 }];
      throw Error("Unexpected read");
    },
    $executeRaw: async (sql: TemplateStringsArray, ...args: string[]) => {
      const query = sql.join("?");
      if (query.includes("DELETE FROM dozo_browser_consents")) requests.push({ forget: args });
      else if (query.includes("INSERT INTO dozo_browser_choices")) {
        state.selected = args[4];
        if (state.cancelOnWrite) controller.abort();
      } else if (query.includes("DELETE FROM dozo_browser_choices")) state.selected = undefined;
      else throw Error("Unexpected write");
    },
  };
  const deps = { prisma, userDevices: devices } as unknown as RouterDeps;
  const ctx = createRouterContext(deps);
  const record = bot as unknown as Awaited<ReturnType<typeof ctx.repos.getBot>>;
  const routes = pairedBrowserRoutes({
    ...ctx,
    repos: { ...ctx.repos, getBot: async () => record },
  });
  const client = createRouterClient(routes, {
    context: () => ({ ...session, spacePaused: false }),
  });
  return {
    client,
    session,
    actor,
    state,
    bot,
    deps,
    requests,
    options: () => pairedBrowserOptions(deps, session, record),
  };
}

describe("signing in on a paired computer", () => {
  it("opens the site's home on the computer the owner chose and only uses it after Done", async () => {
    const { client, options, requests } = setup();
    const devices = [{ deviceId: "laptop", name: "Notebook" }];
    expect(await options()).toEqual({ paired: { devices, selected: null } });
    await expect(client.signInOnDevice(input)).resolves.toEqual({ signedIn: true });
    expect(requests).toEqual([
      { forget: ["bot", "laptop"] },
      { user: "owner", id: "laptop", botId: "bot", method: "pageBrowserCleared", forgotten: true },
      { user: "owner", id: "laptop", botId: "bot", method: "provision" },
      {
        user: "owner",
        id: "laptop",
        botId: "bot",
        botName: "Scout",
        method: "pageBrowserSignIn",
        site: "example.com",
      },
    ]);
    expect(await options()).toEqual({
      paired: { devices, selected: { name: "Notebook", connected: true } },
    });
    await client.restoreDefault({ botId: "bot" });
    expect(await options()).toEqual({ paired: { devices, selected: null } });
    expect(requests).toHaveLength(4);
  });

  it("retains the previous choice on Cancel or a malformed device answer", async () => {
    const { client, state } = setup();
    state.selected = "previous";
    for (const answer of [false, 1, "yes"]) {
      state.signedIn = answer;
      expect(await client.signInOnDevice(input)).toEqual({ signedIn: false });
      expect(state.selected).toBe("previous");
    }
  });

  it("shows an unavailable device and still lets the owner return to the default", async () => {
    const { deps, client, options, state } = setup();
    deps.userDevices = undefined;
    expect(await options()).toEqual({});
    state.selected = "gone";
    expect(await options()).toEqual({
      paired: { devices: [], selected: { name: "", connected: false } },
    });
    await expect(client.signInOnDevice(input)).rejects.toThrow();
    await client.restoreDefault({ botId: "bot" });
    expect(state.selected).toBeUndefined();
  });

  it("refuses a different device, missing browser, lost connection or concurrent login before any command", async () => {
    for (const flag of ["paired", "offline", "different", "disabled", "busy", "signedOut"]) {
      const { state, client, requests } = setup();
      if (flag === "paired") state.pair = false;
      if (flag === "offline") state.link.connected = false;
      if (flag === "different") state.link.deviceId = "substitute";
      if (flag === "disabled") state.link.capabilities = ["shell"];
      if (flag === "busy") state.busy = true;
      if (flag === "signedOut") state.authorized = false;
      await expect(client.signInOnDevice(input), flag).rejects.toThrow();
      expect(requests, flag).toEqual([]);
    }
  });

  it("rejects a revoked session, device or chat when a late answer arrives", async () => {
    for (const flag of ["session", "device", "chat"]) {
      const { state, client } = setup();
      if (flag === "session") state.signedOutOnDone = true;
      if (flag === "device") state.revokedOnDone = true;
      if (flag === "chat") state.allowed = false;
      await expect(client.signInOnDevice(input), flag).rejects.toThrow();
      expect(state.selected, flag).toBeUndefined();
    }
  });

  it("propagates cancellation during the native dialog without applying a choice", async () => {
    const { client, state } = setup();
    state.selected = "previous";
    state.cancelRequest = true;
    await expect(client.signInOnDevice(input)).rejects.toMatchObject({ name: "AbortError" });
    expect(state.selected).toBe("previous");
  });

  it("rolls back a cancelled switch and ignores a late reset even with a valid lease", async () => {
    const { deps, state, session } = setup();
    const lease = { key: "choice", fence: 1, signal: session.signal };
    const key = { userId: "owner", spaceId: "home", threadId: "main", botId: "bot" };
    state.selected = "previous";
    state.cancelOnWrite = true;
    for (const selection of ["new", null]) {
      await expect(setBrowserChoice(deps.prisma, key, selection, lease)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(state.selected).toBe("previous");
    }
  });

  it("keeps device errors private and makes an unavailable choice removable", async () => {
    const { state, client, options } = setup();
    state.selected = "previous";
    state.failed = true;
    await expect(client.signInOnDevice(input)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Could not sign in",
    });
    expect(state.selected).toBe("previous");
    state.listFailed = true;
    expect(await options()).toEqual({
      paired: { devices: [], selected: { name: "", connected: false } },
    });
    await client.restoreDefault({ botId: "bot" });
    expect(state.selected).toBeUndefined();
  });

  it("keeps a shared chat and disabled tools out, but admits the owner's private member chat", async () => {
    const { bot, client, state, options, requests } = setup();
    for (const tool of ["user_computer_shell", "browser_sign_in"]) {
      bot.disabledBuiltinTools = [tool];
      expect(await options()).toEqual({});
      await expect(client.signInOnDevice(input)).rejects.toThrow();
    }
    bot.disabledBuiltinTools = [];
    state.shared = true;
    await expect(client.signInOnDevice(input)).rejects.toThrow();
    bot.conversationMode = "private";
    bot.thread.memberUserId = "other";
    expect(await options()).toEqual({});
    expect(requests).toEqual([]);
    bot.thread.memberUserId = "owner";
    expect(await client.signInOnDevice(input)).toEqual({ signedIn: true });
  });

  it("never exposes pairing to a different user, Space or a client without a browser session", async () => {
    for (const flag of ["userId", "spaceId", "sessionId", "browserSessionCookie"] as const) {
      const { actor, client, session, options, requests } = setup();
      if (flag === "userId" || flag === "spaceId") actor[flag] = "other";
      else session[flag] = "";
      expect(await options()).toEqual({});
      await expect(client.signInOnDevice(input)).rejects.toThrow();
      await expect(client.restoreDefault({ botId: "bot" })).rejects.toThrow();
      expect(requests).toEqual([]);
    }
  });

  it("refuses raw URLs, subdomains and internal hosts at the server boundary", async () => {
    const { client, requests } = setup();
    for (const site of [
      "https://example.com/?code=test",
      "login.example.com",
      "127.0.0.1",
      "not a site",
    ]) {
      await expect(client.signInOnDevice({ ...input, site })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(requests).toEqual([]);
  });
});
