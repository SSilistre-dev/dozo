// Things of the isolation world a person keeps that only a send, a turn or a telephony provider
// leaves: a side chat, a picture the owner sent, and a phone call the bot placed for the owner.
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import { createThreadMessageInTransaction } from "@rakazo/db";
import type {
  IsolationApp,
  IsolationHandles,
  Person,
  Target,
} from "./dozo-isolation.test-support.js";
import { rpc, waitUntilBotIdle } from "./dozo-isolation.test-support.js";
import { asSystem } from "./system-db.js";

/**
 * A finished answer in the bot's main chat, and a side chat only the owner sees, asked about the
 * chat's first message. System inserts, not turns: a turn writes the last prompt to the computer
 * the Space shares, where a member may read it. The answer is no canary: a member may make a page
 * of their own from it. The side chat's words end in "hello", which a quoted passage repeats.
 */
export async function seedSideChat(
  world: { app: IsolationApp; db: PrismaClient },
  owner: Person,
  spaceId: string,
  ids: Target["ids"],
  mark: (kind: string) => string,
) {
  const botId = ids.botId!;
  const side = await rpc<{ id: string }>(
    world,
    owner.cookie,
    "threads/startSideChat",
    { botId, messageId: ids.messageId },
    spaceId,
  );
  const system = asSystem(world.db);
  const reply = await system.$transaction((tx) =>
    createThreadMessageInTransaction(tx, {
      threadId: ids.threadId!,
      botId,
      role: "bot",
      blocks: [{ kind: "text", text: "iso plain answer" }],
    }),
  );
  const question = await system.$transaction((tx) =>
    createThreadMessageInTransaction(tx, {
      threadId: side.id,
      role: "user",
      authorUserId: owner.userId,
      blocks: [{ kind: "text", text: `${mark("sidemessage")} hello` }],
    }),
  );
  ids.plainReplyMessageId = reply.id;
  ids.sideThreadId = side.id;
  ids.sideMessageId = question.id;
}

/** A 1x1 PNG. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/**
 * A picture sent the way the composer sends one, in the bot's main chat. The message keeps a copy
 * of the upload as an artifact of its own, so its id is read from the stored picture block.
 */
export async function seedImageMessage(
  world: { app: IsolationApp; handles: IsolationHandles; db: PrismaClient },
  owner: Person,
  spaceId: string,
  ids: Target["ids"],
) {
  const botId = ids.botId!;
  const upload = await rpc<{ id: string }>(
    world,
    owner.cookie,
    "artifacts/create",
    { botId, name: "iso-picture.png", mimeType: "image/png", contentBase64: PIXEL },
    spaceId,
  );
  await rpc(
    world,
    owner.cookie,
    "threads/send",
    { botId, text: "iso picture", artifactIds: [upload.id] },
    spaceId,
  );
  await waitUntilBotIdle(world, owner.cookie, { botId }, spaceId);
  const message = await world.db.message.findFirstOrThrow({
    where: { threadId: ids.threadId!, role: "user", authorUserId: owner.userId },
    orderBy: { seq: "desc" },
    select: { id: true, blocks: true },
  });
  const picture = (message.blocks as { kind?: string; artifactId?: string }[]).find(
    (block) => block.kind === "image",
  );
  if (!picture?.artifactId) throw new Error("the sent message holds no picture");
  ids.imageMessageId = message.id;
  ids.imageArtifactId = picture.artifactId;
}

/**
 * A connected phone call of the owner's with one line said, as the telephony provider's adapter
 * writes it: a system insert, since placing one needs a provider that dials. No job watches it.
 * Only the line is a canary: the transcript is what a person reads of a call.
 */
export async function seedPhoneCall(
  db: PrismaClient,
  owner: Person,
  target: Target,
  mark: (kind: string) => string,
) {
  const { ids, spaceId } = target;
  const call = await asSystem(db).phoneCall.create({
    data: {
      id: randomUUID(),
      spaceId,
      userId: owner.userId,
      botId: ids.botId!,
      threadId: ids.threadId!,
      runId: ids.runId!,
      provider: "emulator",
      toNumber: "+15555550100",
      toLabel: "iso party",
      goal: "iso goal",
      status: "connected",
      transcript: [{ speaker: "party", text: mark("phonecallline"), atMs: 0 }],
      streamTokenHash: "0".repeat(64),
      maxSeconds: 600,
      connectedAt: new Date(),
    },
  });
  ids.phoneCallId = call.id;
}
