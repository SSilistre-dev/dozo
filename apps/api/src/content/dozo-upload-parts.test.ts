import { buffer } from "node:stream/consumers";
import type { Actor } from "@rakazo/contracts";
import { AttachmentValidationError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { sweepExpiredArtifactUploadParts } from "./artifact-chunked-uploads.js";
import { mountArtifactHttpRoutes } from "./artifact-routes.js";
import { dozoRetireUploadPart } from "./dozo-upload-parts.js";

const actor: Actor = {
  userId: "u",
  spaceId: "s",
  email: "user@example.test",
  isDeploymentOwner: false,
};
type Slot = { uploadId: string; partNumber: number };
type Row = Slot & {
  id: string;
  storageKey: string;
  spaceId: string;
  userId: string;
  expiresAt: Date;
  size: number;
};
type Filter = Partial<Pick<Row, "uploadId" | "spaceId" | "userId" | "storageKey">> & {
  expiresAt?: { lt: Date };
  id?: string | { in: string[] };
  OR?: Pick<Row, "id" | "storageKey">[];
};

function matches(row: Row, where: Filter): boolean {
  const { expiresAt, id, OR, ...fields } = where;
  if (expiresAt && row.expiresAt >= expiresAt.lt) return false;
  if (id && !(typeof id === "string" ? row.id === id : id.in.includes(row.id))) return false;
  if (OR && !OR.some((pair) => matches(row, pair))) return false;
  return Object.entries(fields).every(([key, value]) => row[key as keyof Row] === value);
}

/** No storage or database calls leave the test. Run the real signed HTTP requests and sweep. */
async function session(size = 1) {
  const rows = new Map<string, Row>();
  const blobs = new Map<string, Buffer>();
  let next = 0;
  const state = { lost: false };
  const slot = (key: Slot) => `${key.uploadId}/${key.partNumber}`;
  const findMany = vi.fn(async ({ where }: { where: Filter }) =>
    [...rows.values()].filter((row) => matches(row, where)).map((row) => ({ ...row })),
  );
  const deleteMany = vi.fn(async ({ where }: { where: Filter }) => {
    let count = 0;
    for (const [key, row] of rows) {
      if (matches(row, where) && rows.delete(key)) count++;
    }
    return { count };
  });
  const db = {
    $transaction: async (fn: (client: unknown) => Promise<unknown>) => {
      const result = await fn(db);
      if (state.lost) throw new Error("lost commit response");
      return result;
    },
    $queryRaw: async () => [],
    bot: { findFirst: async () => ({ id: "bot", thread: { id: "main" } }) },
    deploymentSettings: { findUnique: async () => null },
    artifact: { create: async () => ({ id: "saved", createdAt: new Date(0) }) },
    artifactUploadPart: {
      findMany,
      deleteMany,
      findUnique: async ({ where }: { where: { uploadId_partNumber: Slot } }) =>
        rows.get(slot(where.uploadId_partNumber)) ?? null,
      upsert: async ({ create, update }: { create: Row; update: Partial<Row> }) => {
        const key = slot(create);
        const old = rows.get(key);
        const row = old ? { ...old, ...update } : { ...create, id: `row-${++next}` };
        rows.set(key, row);
        return row;
      },
    },
  };
  const remove = vi.fn(async (key: string) => {
    blobs.delete(key);
  });
  const artifacts = {
    remove,
    putStream: async ({ bytes }: { bytes: AsyncIterable<Uint8Array> }) => {
      const id = `blob-${++next}`;
      blobs.set(id, await buffer(bytes));
      return { id };
    },
    async *getStream(key: string) {
      yield blobs.get(key)!;
    },
  };
  const app = new Hono();
  const deps = { prisma: db, artifacts, env: { maxUploadSizeBytes: 64 } };
  mountArtifactHttpRoutes(app, deps as never, async () => actor, {} as never);
  const init = await app.request("/api/artifacts/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      botId: "bot",
      name: "a.txt",
      mimeType: "text/plain",
      size,
      chunkSize: 1,
    }),
  });
  expect(init.status).toBe(200);
  const { uploadId, uploadToken } = (await init.json()) as {
    uploadId: string;
    uploadToken: string;
  };
  const base = `/api/artifacts/uploads/${uploadId}`;
  const headers = { "x-rakazo-upload-token": uploadToken };
  const put = (body: string, part = 1) =>
    app.request(`${base}/parts/${part}`, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/octet-stream" },
      body,
    });
  const complete = (receipt: unknown) =>
    app.request(`${base}/complete`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ parts: [receipt] }),
    });
  const abort = () => app.request(base, { method: "DELETE", headers });
  const sweep = sweepExpiredArtifactUploadParts(deps as never);
  const active = (part = 1) => rows.get(`${uploadId}/${part}`)!;
  return {
    db,
    uploadId,
    rows,
    blobs,
    findMany,
    deleteMany,
    remove,
    state,
    active,
    put,
    complete,
    abort,
    sweep,
  };
}

describe("staged upload cleanup", () => {
  it("keeps a failed listing and then a failed removal retryable", async () => {
    const h = await session(2);
    await h.put("a");
    await h.put("b", 2);
    const first = h.active().storageKey;
    h.findMany.mockRejectedValueOnce(new Error("read failed"));
    expect((await h.abort()).status).toBe(200);
    expect(h.deleteMany).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
    h.remove.mockRejectedValueOnce(new Error("offline"));
    await h.abort();
    expect([...h.blobs.keys()]).toEqual([first]);
    expect([...h.rows.values()].map((part) => part.storageKey)).toEqual([first]);
    await h.abort();
    expect(h.blobs.size).toBe(0);
    expect(h.rows.size).toBe(0);
  });

  it.each(["abort", "sweep"] as const)("keeps a concurrent retry during %s", async (action) => {
    const h = await session();
    await h.put("a");
    const row = h.active();
    if (action === "sweep") row.expiresAt = new Date(0);
    h.remove.mockImplementationOnce(async (key) => {
      h.blobs.delete(key);
      expect((await h.put("b")).status).toBe(200);
    });
    const result = await h[action]();
    if (action === "sweep") expect(result).toBe(0);
    expect(h.active()).toMatchObject({ id: row.id });
    expect(h.blobs.get(h.active().storageKey)?.toString()).toBe("b");
  });

  it("retries a superseded key without completing or clearing its replacement with a stale receipt", async () => {
    const h = await session();
    const first = await (await h.put("a")).json();
    h.remove.mockRejectedValueOnce(new Error("busy"));
    const second = await (await h.put("b")).json();
    expect(h.blobs.size).toBe(2);
    expect((await h.complete(first)).status).toBe(400);
    expect(await h.sweep()).toBe(1);
    expect(h.blobs.get(h.active().storageKey)?.toString()).toBe("b");
    expect((await h.complete(second)).status).toBe(200);
    expect(h.rows.size).toBe(0);
    expect([...h.blobs.values()]).toEqual([Buffer.from("b")]);
  });

  it("preserves the tracked blob when the response to commit is lost", async () => {
    const h = await session();
    h.state.lost = true;
    expect((await h.put("a")).status).toBe(500);
    expect(h.blobs.get(h.active().storageKey)?.toString()).toBe("a");
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("leaves an untracked part for the sweep if both tracking and immediate removal fail", async () => {
    const h = await session();
    vi.spyOn(h.db.artifactUploadPart, "upsert").mockRejectedValueOnce(new Error("rolled back"));
    h.remove.mockRejectedValueOnce(new Error("offline"));
    expect((await h.put("a")).status).toBe(500);
    expect(h.blobs.size).toBe(1);
    expect(h.active()).toBeUndefined();
    expect(await h.sweep()).toBe(1);
    expect(h.blobs.size).toBe(0);
    expect(h.rows.size).toBe(0);
  });

  it("does not enqueue a missing blob when a write rolls back", async () => {
    const h = await session();
    vi.spyOn(h.db.artifactUploadPart, "upsert").mockRejectedValueOnce(new Error("rolled back"));
    h.remove.mockImplementationOnce(async (key) => {
      h.blobs.delete(key);
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    });
    expect((await h.put("a")).status).toBe(500);
    expect(h.rows.size).toBe(0);
    expect(h.blobs.size).toBe(0);
  });

  it("reads the preceding write only after the competing transaction releases its lock", async () => {
    const h = await session();
    const lock = deferred();
    const tx = { ...h.db, $queryRaw: () => lock.promise } as unknown as Prisma.TransactionClient;
    const pending = dozoRetireUploadPart(tx, actor, h.uploadId, 1, "next");
    expect((await h.put("a")).status).toBe(200);
    lock.resolve();
    expect((await pending)?.storageKey).toBe(h.active().storageKey);
  });

  it("never retires another member's or space's part or the same storage key", async () => {
    const upsert = vi.fn();
    for (const old of [{ ...actor, userId: "other" }, { ...actor, spaceId: "other" }, actor]) {
      const tx = {
        $queryRaw: async () => [],
        artifactUploadPart: {
          findUnique: async () => ({ ...old, storageKey: "key" }),
          upsert,
        },
      } as unknown as Prisma.TransactionClient;
      const retire = dozoRetireUploadPart(tx, actor, "upload", 1, "key");
      if (old === actor) await expect(retire).resolves.toBeNull();
      else await expect(retire).rejects.toBeInstanceOf(AttachmentValidationError);
    }
    expect(upsert).not.toHaveBeenCalled();
  });
});
