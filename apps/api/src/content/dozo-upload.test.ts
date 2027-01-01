import { buffer } from "node:stream/consumers";
import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { ChatMovedError, IsolationError, SharedSpaceFullError } from "@rakazo/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mountArtifactHttpRoutes } from "./artifact-routes.js";
import { createOwnedArtifact, createOwnedArtifactStream } from "./artifacts.js";
import { assertDozoUploadThread, dozoUploadTarget } from "./dozo-upload.js";

const actor: Actor = {
  spaceId: "space",
  userId: "member",
  email: "member@example.test",
  isDeploymentOwner: false,
};
const target = { botId: "bot" };
const file = { ...target, groupId: "group", name: "note.txt", mimeType: "text/plain" };

function upload() {
  const stored = new Set(["saved"]);
  const create = vi.fn(async () => ({ id: "created" }));
  const findFirst = vi.fn(async ({ where }: { where: { storageKey?: string } }) =>
    where.storageKey === "saved" ? { id: "earlier" } : null,
  );
  const state = { key: "new", billed: true, lost: false };
  const tx = {
    $queryRaw: async (sql: Prisma.Sql | TemplateStringsArray) =>
      "sql" in sql && sql.sql.includes("SUM") ? [{ used: "1048577" }] : [],
    deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: state.billed }) },
    dozoPlanQuota: { findMany: async () => [{ tier: "standard", sharedSpaceMb: 1 }] },
    space: { findUnique: async () => ({ organizationId: "org", organization: {} }) },
    artifact: { create, findFirst },
  };
  const prisma = {
    ...tx,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const value = await fn(tx);
      if (state.lost) throw new Error("lost commit response");
      return value;
    },
  } as unknown as PrismaClient;
  const put = vi.fn(async () => {
    stored.add(state.key);
    return { id: state.key };
  });
  const remove = vi.fn(async (key: string) => stored.delete(key));
  const artifacts = {
    put,
    putStream: async ({ bytes }: { bytes: AsyncIterable<Uint8Array> }) => {
      await buffer(bytes);
      return put();
    },
    remove,
  } as unknown as ArtifactStore;
  const deps = { prisma, artifacts, maxUploadSizeBytes: 100 };
  const stream = () =>
    createOwnedArtifactStream(deps, actor, {
      ...file,
      bytes: (async function* () {
        yield Buffer.from("one");
        yield Buffer.from("two");
      })(),
      signal: new AbortController().signal,
    });
  const rpc = (clientNonce?: string) =>
    createOwnedArtifact(deps, actor, { ...file, clientNonce, contentBase64: "YWJj" });
  return { state, stored, create, findFirst, remove, stream, rpc };
}

describe("upload rollback", () => {
  it.each(["rpc", "stream"] as const)("removes only the refused %s blob", async (kind) => {
    const h = upload();
    await expect(h[kind]()).rejects.toBeInstanceOf(SharedSpaceFullError);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.stored).toEqual(new Set(["saved"]));
    expect(h.findFirst).toHaveBeenCalledWith({
      where: { spaceId: actor.spaceId, storageKey: "new" },
      select: { id: true },
    });
  });

  it("preserves a referenced blob and leaves an inconclusive quota lookup alone", async () => {
    const h = upload();
    h.state.key = "saved";
    await expect(h.rpc()).rejects.toBeInstanceOf(SharedSpaceFullError);
    h.state.key = "new";
    h.findFirst.mockRejectedValueOnce(new Error("offline"));
    await expect(h.stream()).rejects.toBeInstanceOf(SharedSpaceFullError);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("does not probe or remove a file after a lost commit response", async () => {
    const h = upload();
    h.state.billed = false;
    h.state.lost = true;
    await expect(h.stream()).rejects.toThrow("lost commit response");
    expect(h.findFirst).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("keeps the original bytes when a racing nonce resolves to the same key", async () => {
    const h = upload();
    h.state.key = "saved";
    const earlier = {
      id: "earlier",
      groupId: "group",
      storageKey: "saved",
      createdAt: new Date(0),
    };
    h.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(earlier);
    await expect(h.rpc("retry")).resolves.toMatchObject({ id: "earlier", replayed: true });
    h.state.lost = true;
    h.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(earlier);
    await expect(h.rpc("retry")).rejects.toThrow("lost commit response");
    expect(h.create).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });
});

function chats() {
  const row = { id: "side", spaceId: actor.spaceId, memberUserId: actor.userId, parent: "main" };
  const state = { visible: true, role: "member", private: false, current: "main", extra: "extra" };
  type Side = Omit<typeof row, "parent"> & { sideChatOfMessage: { threadId: { in: string[] } } };
  const thread = {
    findFirst: vi.fn(async ({ where }: { where: Side }) =>
      where.id === row.id &&
      where.spaceId === row.spaceId &&
      where.memberUserId === row.memberUserId &&
      where.sideChatOfMessage.threadId.in.includes(row.parent)
        ? { id: row.id }
        : null,
    ),
  };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join("").includes("dozo_bot_chats") && state.extra ? [{ threadId: state.extra }] : [],
    spaceMember: { findUnique: async () => (state.role ? { role: state.role } : null) },
    bot: {
      findFirst: async () =>
        state.visible
          ? {
              id: target.botId,
              conversationMode: state.private ? "private" : "shared",
              thread: state.current ? { id: state.current } : null,
              memberThreads: [{ id: "private" }],
            }
          : null,
    },
    thread,
  } as unknown as Prisma.TransactionClient;
  const check = (expected?: string, main = "main") =>
    assertDozoUploadThread(tx, actor, target, main, expected);
  const write = (member: string | null = actor.userId) =>
    dozoUploadTarget(tx, actor, target, member, true);
  return { tx, row, state, thread, check, write };
}

describe("the destination shown during upload", () => {
  it("issues an upload token for an open side and refuses a different member or an archived parent", async () => {
    const h = chats();
    const app = new Hono();
    mountArtifactHttpRoutes(
      app,
      { prisma: h.tx, env: { maxUploadSizeBytes: 64 } } as never,
      async () => actor,
      {} as never,
    );
    const start = () =>
      app.request("/api/artifacts/uploads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...target,
          expectedThreadId: "side",
          name: "a.txt",
          mimeType: "text/plain",
          size: 1,
        }),
      });
    h.row.parent = "extra";
    expect(await (await start()).json()).toMatchObject({ uploadToken: expect.any(String) });
    h.row.memberUserId = "other";
    expect((await start()).status).toBe(409);
    h.row.memberUserId = actor.userId;
    h.state.extra = "";
    expect((await start()).status).toBe(409);
  });

  it("allows the member's sides of the current chat and its open extra chats only", async () => {
    const h = chats();
    await h.check();
    await h.check("main");
    expect(h.thread.findFirst).not.toHaveBeenCalled();
    await h.check("side");
    h.row.parent = "extra";
    await h.check("side");
    await expect(h.check("extra")).rejects.toBeInstanceOf(ChatMovedError);
    h.state.extra = "";
    await expect(h.check("side")).rejects.toBeInstanceOf(ChatMovedError);
    h.row.parent = "main";
    await expect(h.check("side", "private")).rejects.toBeInstanceOf(ChatMovedError);
    h.row.memberUserId = "other";
    await expect(h.check("side")).rejects.toBeInstanceOf(ChatMovedError);
    h.row.memberUserId = actor.userId;
    h.row.spaceId = "elsewhere";
    await expect(h.check("side")).rejects.toBeInstanceOf(ChatMovedError);
  });

  it("never resolves a group mismatch or a missing main chat via a side chat", async () => {
    const { tx, thread } = chats();
    await expect(
      assertDozoUploadThread(tx, actor, { groupId: "group" }, "main", "side"),
    ).rejects.toBeInstanceOf(ChatMovedError);
    await expect(
      assertDozoUploadThread(tx, actor, target, undefined, "side"),
    ).rejects.toBeInstanceOf(ChatMovedError);
    expect(thread.findFirst).not.toHaveBeenCalled();
  });

  it("binds the final lookup to the correct owner even for chats with the same audience", async () => {
    const { tx } = chats();
    expect(await dozoUploadTarget(tx, actor, file, null, false)).toEqual({ groupId: "group" });
    expect(await dozoUploadTarget(tx, actor, target, null, false)).toEqual({ botId: "bot" });
    expect(await dozoUploadTarget(tx, actor, target, actor.userId, false)).toEqual({
      memberBotId: "bot",
    });
  });

  it("rechecks the member and current parents on a side write after streaming", async () => {
    const h = chats();
    expect(await h.write()).toEqual({
      memberUserId: actor.userId,
      sideChatOfMessage: { threadId: { in: ["main", "extra"] } },
    });
    h.state.current = "";
    await expect(h.write()).rejects.toBeInstanceOf(ChatMovedError);
    h.state.private = true;
    h.state.extra = "";
    expect(await h.write()).toMatchObject({
      sideChatOfMessage: { threadId: { in: ["private"] } },
    });
    await expect(h.write(null)).rejects.toBeInstanceOf(ChatMovedError);
    h.state.visible = false;
    await expect(h.write()).rejects.toBeInstanceOf(IsolationError);
    h.state.visible = true;
    h.state.role = "";
    await expect(h.write()).rejects.toBeInstanceOf(IsolationError);
  });
});
