import { randomUUID } from "node:crypto";
import { buffer } from "node:stream/consumers";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  spaceContentLock,
  tryAdvisoryLock,
} from "@rakazo/db";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { archiveChat, createChat } from "../dozo-bot-chats-store.js";
import { mountArtifactHttpRoutes } from "./artifact-routes.js";
import { dozoUploadTarget } from "./dozo-upload.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("HTTP uploads (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let actor: Actor;
  let botId: string;
  let main: string;

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    system = asSystem(db.prisma);
    const identity = await runAsSystem("test upload owner", () =>
      provisionMessagingIdentity(db.prisma, {
        provider: "test",
        address: `upload-${randomUUID()}`,
      }),
    );
    const { userId, spaceId, threadId } = identity;
    botId = identity.botId;
    main = threadId;
    actor = { userId, spaceId, email: "member@example.test", isDeploymentOwner: false };
  });

  afterAll(async () => {
    if (actor) {
      await system.messagingIdentity.deleteMany({ where: { userId: actor.userId } });
      await system.organization.deleteMany({ where: { id: actor.spaceId } });
      await system.user.deleteMany({ where: { id: actor.userId } });
    }
    await db?.prisma.$disconnect();
    await db?.pool.end();
  });

  async function sideOf(threadId: string) {
    const message = await createThreadMessage(system, {
      threadId,
      role: "bot",
      botId,
      blocks: [{ kind: "text", text: "Question" }],
    });
    return system.thread.create({
      data: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        memberUserId: actor.userId,
        sideChatOfMessageId: message.id,
      },
    });
  }

  function routes() {
    const app = new Hono();
    const blobs = new Map<string, Buffer>();
    const artifacts = {
      async putStream({ bytes }: { bytes: AsyncIterable<Uint8Array> }) {
        const id = randomUUID();
        blobs.set(id, await buffer(bytes));
        return { id };
      },
      async remove(key: string) {
        blobs.delete(key);
      },
    };
    mountArtifactHttpRoutes(
      app,
      { prisma: db.prisma, artifacts, env: { maxUploadSizeBytes: 64 } } as never,
      async () => actor,
      {} as never,
    );
    const start = async (expectedThreadId: string) => {
      const response = await app.request("/api/artifacts/uploads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botId,
          expectedThreadId,
          name: "a.txt",
          mimeType: "text/plain",
          size: 1,
        }),
      });
      expect(response.status).toBe(200);
      const { uploadId, uploadToken } = (await response.json()) as {
        uploadId: string;
        uploadToken: string;
      };
      const url = `/api/artifacts/uploads/${uploadId}`;
      const headers = { "x-rakazo-upload-token": uploadToken };
      const put = async (body: string) => {
        const part = await app.request(`${url}/parts/1`, {
          method: "PUT",
          headers: { ...headers, "content-type": "application/octet-stream" },
          body,
        });
        expect(part.status).toBe(200);
        return part.json();
      };
      return { url, headers, uploadId, put };
    };
    return { app, blobs, start };
  }

  it("holds off removal in this Space until the side write commits", async () => {
    const removalCanStart = (spaceId: string) =>
      system.$transaction((tx) => tryAdvisoryLock(tx, spaceContentLock(spaceId)));
    await system.$transaction(async (tx) => {
      await dozoUploadTarget(tx, actor, { botId }, actor.userId, true);
      expect(await removalCanStart(actor.spaceId)).toBe(false);
      expect(await removalCanStart(randomUUID())).toBe(true);
    });
    expect(await removalCanStart(actor.spaceId)).toBe(true);
  });

  it("serializes competing first writes and replacements without dropping a physical key", async () => {
    const { start, blobs } = routes();
    const { put, uploadId } = await start(main);
    await Promise.all(["a", "b", "c"].map(put));
    const rows = await system.artifactUploadPart.findMany({ where: { spaceId: actor.spaceId } });
    expect(rows).toEqual([expect.objectContaining({ uploadId, userId: actor.userId })]);
    expect([...blobs.keys()]).toEqual([rows[0]!.storageKey]);
  });

  it("keeps side uploads private and rechecks an extra chat on completion", async () => {
    const { app, blobs, start } = routes();
    const extra = await runAsTenant(actor, () =>
      db.prisma.$transaction((tx) => createChat(tx, actor, { botId, name: "Extra" })),
    );
    const direct = (expectedThreadId: string) => {
      const params = new URLSearchParams({ botId, expectedThreadId, mimeType: "text/plain" });
      return app.request(`/api/artifacts?${params}`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-rakazo-file-name": "a.txt" },
        body: "a",
      });
    };
    const side = await sideOf(extra.id);
    expect((await direct(extra.id)).status).toBe(409);
    expect(blobs.size).toBe(0);
    for (const thread of [await sideOf(main), side]) {
      const response = await direct(thread.id);
      expect(response.status).toBe(200);
      const { id } = (await response.json()) as { id: string };
      expect(await system.artifact.findUnique({ where: { id } })).toMatchObject({
        botId,
        memberUserId: actor.userId,
      });
    }
    const { put, url, headers } = await start(side.id);
    const part = await put("c");
    await runAsTenant(actor, () =>
      db.prisma.$transaction((tx) =>
        archiveChat(tx, actor, { botId, chatId: extra.id, archived: true }),
      ),
    );
    const result = await app.request(`${url}/complete`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ parts: [part] }),
    });
    expect(result.status).toBe(409);
    expect(blobs.size).toBe(2);
    expect(await system.artifact.count({ where: { botId } })).toBe(2);
  });
});
