import type { ModelCatalogEntry } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spaceQueries } from "../../lib/query/query";

const { selected } = vi.hoisted(() => ({ selected: vi.fn<() => string | null>(() => null) }));
vi.mock("../../lib/query/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/query/rpc")>()),
  selectedSpaceId: selected,
}));

import { readChatCatalog, readRoleCatalog, SHARED_CATALOG_MS } from "./dozo-model-catalog";

const entry = (id: string, extra: Partial<ModelCatalogEntry> = {}) =>
  ({ provider: "p", id, label: id, billing: "", ...extra }) as ModelCatalogEntry;
const chat = entry("chat");
const cli = entry("cli", { cliSetup: { signInCommand: "tool login" } });
const decision = entry("decision", { protocol: "decisions" });
/** What the server answers per role: only main lists the CLI models, only approval the decisions. */
const main = [chat, cli];
const approval = [chat, decision];

function server(...answers: Array<Promise<ModelCatalogEntry[]>>) {
  const forRole = vi.fn(
    (input: { role: string }, _options?: unknown) =>
      answers.shift() ?? Promise.resolve(input.role === "approval" ? approval : main),
  );
  return { forRole, rpc: { models: { forRole } } as never };
}

beforeEach(() => selected.mockReturnValue(null));

describe("one catalog read for the Models screen", () => {
  it("serves the chat list and the main list from one read, and approval from its own", async () => {
    const client = new QueryClient();
    const { forRole, rpc } = server();
    await expect(readChatCatalog(client, spaceQueries("u", "s"), rpc)).resolves.toEqual(main);
    await expect(readRoleCatalog(client, "u", "s", rpc, "main")).resolves.toEqual(main);
    expect(forRole).toHaveBeenCalledTimes(1);
    expect(forRole).toHaveBeenCalledWith({ role: "main" });
    await expect(readRoleCatalog(client, "u", "s", rpc, "approval")).resolves.toEqual(approval);
    expect(forRole).toHaveBeenCalledTimes(2);
  });

  it("joins a read still in flight", async () => {
    const client = new QueryClient();
    const answer = deferred<ModelCatalogEntry[]>();
    const { forRole, rpc } = server(answer.promise);
    const list = readChatCatalog(client, spaceQueries("u", "s"), rpc);
    await flush();
    const role = readRoleCatalog(client, "u", "s", rpc, "main");
    answer.resolve(main);
    await expect(list).resolves.toEqual(main);
    await expect(role).resolves.toEqual(main);
    expect(forRole).toHaveBeenCalledTimes(1);
  });

  it("reads the catalog of the space it names when the last read is old", async () => {
    const client = new QueryClient();
    const { forRole, rpc } = server();
    await readRoleCatalog(client, "u", "s", rpc, "main");
    expect(forRole).toHaveBeenLastCalledWith(
      { role: "main", expectedUserId: "u" },
      { context: { spaceId: "s" } },
    );
    await readRoleCatalog(client, "u", "s", rpc, "main", () => Date.now() + SHARED_CATALOG_MS);
    expect(forRole).toHaveBeenCalledTimes(2);
  });

  it("shares the screen's unscoped read only for the Space it answered for", async () => {
    const client = new QueryClient();
    const { forRole, rpc } = server();
    const unscoped = spaceQueries("u", null);
    client.setQueryData(unscoped.me.queryKey(), { spaceId: "s" } as never);
    await readChatCatalog(client, unscoped, rpc);
    await readRoleCatalog(client, "u", "s", rpc, "main");
    expect(forRole).toHaveBeenCalledTimes(1);
    // Settings bound to another Space while none is selected: not the unscoped read's Space.
    await readRoleCatalog(client, "u", "other", rpc, "main");
    expect(forRole).toHaveBeenCalledTimes(2);
    expect(forRole).toHaveBeenLastCalledWith(
      { role: "main", expectedUserId: "u" },
      { context: { spaceId: "other" } },
    );
    selected.mockReturnValue("s");
    await readRoleCatalog(client, "u", "s2", rpc, "main");
    expect(forRole).toHaveBeenCalledTimes(3);
  });

  it("after a change, joins the refresh's new read rather than keeping the old one", async () => {
    const client = new QueryClient();
    const changed = deferred<ModelCatalogEntry[]>();
    const { forRole, rpc } = server(Promise.resolve(main), changed.promise);
    const queries = spaceQueries("u", "s");
    await readChatCatalog(client, queries, rpc);
    const refresh = readChatCatalog(client, queries, rpc);
    await flush();
    const role = readRoleCatalog(client, "u", "s", rpc, "main");
    changed.resolve([chat]);
    await expect(refresh).resolves.toEqual([chat]);
    await expect(role).resolves.toEqual([chat]);
    expect(forRole).toHaveBeenCalledTimes(2);
  });

  it("takes no answer that a change has marked out of date", async () => {
    const client = new QueryClient();
    const { forRole, rpc } = server(Promise.resolve([chat]));
    const queries = spaceQueries("u", "s");
    await readRoleCatalog(client, "u", "s", rpc, "approval");
    await client.invalidateQueries({ queryKey: queries.models.forRole.key() });
    await expect(readRoleCatalog(client, "u", "s", rpc, "approval")).resolves.toEqual(approval);
    expect(forRole).toHaveBeenCalledTimes(2);
  });

  it("reads again when the read it joined is cancelled before any answer", async () => {
    const client = new QueryClient();
    const first = deferred<ModelCatalogEntry[]>();
    const { forRole, rpc } = server(first.promise, Promise.resolve([chat]));
    const role = readRoleCatalog(client, "u", "s", rpc, "approval");
    await flush();
    await client.cancelQueries();
    await expect(role).resolves.toEqual([chat]);
    expect(forRole).toHaveBeenCalledTimes(2);
  });

  it("passes on a failed read", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rpc } = server(Promise.reject(new Error("down")));
    await expect(readRoleCatalog(client, "u", "s", rpc, "main")).rejects.toThrow("down");
  });
});
