// More of what a person keeps in the isolation world's extended Space: finished meetings, a
// page's review, command and share rules, a replay, the bot's learning and memory, and the apps
// (a collection, a calendar entry, a sidebar pin, mail). Called from `seedExtras`, with its helpers.
import { randomUUID } from "node:crypto";
import { createSecretStore } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { createThreadMessage } from "@rakazo/db";
import type { Person } from "./dozo-isolation.test-support.js";
import { ISOLATION_ENCRYPTION_KEY, rand } from "./dozo-isolation.test-support.js";
import type { MatrixTarget } from "./dozo-isolation-inputs.test-support.js";
import { asSystem } from "./system-db.js";

export async function seedAppItems(
  db: PrismaClient,
  owner: Person,
  target: MatrixTarget,
  {
    mark,
    call,
    step,
  }: {
    mark: (kind: string) => string;
    call: <T>(procedure: string, body: unknown) => Promise<T>;
    step: (name: string, work: () => Promise<void>) => Promise<void>;
  },
) {
  const { ids, spaceId } = target;
  const botId = ids.botId!;
  const system = asSystem(db);
  const userId = owner.userId;
  // The main computer is held by a teaching session. A separate idle Team Computer reaches
  // the erase permission check instead of stopping at "Someone else is using this computer".
  await step("idle computer", async () => {
    const key = randomUUID();
    const computer = await system.computer.create({
      data: {
        spaceId,
        userId,
        scope: "team",
        scopeKey: key,
        homeKey: key,
        kind: "fake",
        homeVersions: {
          create: { storageId: key, revision: "before-erase", savedAt: new Date() },
        },
      },
    });
    await system.bot.update({
      where: { id: ids.waitBotId! },
      data: { computerId: computer.id },
    });
    ids.eraseComputerId = computer.id;
  });
  await step("group reply root", async () => {
    const thread = await system.thread.findUniqueOrThrow({ where: { groupId: ids.groupId! } });
    const message = await createThreadMessage(system, {
      threadId: thread.id,
      role: "user",
      authorUserId: userId,
      blocks: [{ kind: "text", text: "iso group question" }],
    });
    ids.groupMessageId = message.id;
  });
  await step("private dashboard card", async () => {
    const thread = await system.thread.findUniqueOrThrow({ where: { botId: ids.waitBotId! } });
    const card = await createThreadMessage(system, {
      threadId: thread.id,
      botId: ids.waitBotId!,
      role: "bot",
      blocks: [
        {
          kind: "app_connect",
          requestedByUserId: userId,
          provider: "iso",
          name: mark("privatecard"),
          description: "",
          logo: null,
          status: "pending",
        },
      ],
    });
    ids.cardMessageId = card.id;
  });
  // The other connection deliberately has an unreadable key. This one must reach the in-process
  // transport for its owner, and no one else's request may send it there.
  await step("model probe", async () => {
    const modelId = `iso-model-${rand()}`;
    const stored = await createSecretStore(ISOLATION_ENCRYPTION_KEY, {}).put(
      JSON.stringify({
        kind: "openai_compatible",
        baseUrl: "https://model.example.test/v1",
        apiKey: "offline-fixture",
        enabledModelIds: [modelId],
      }),
      {
        operationId: "cred",
        traceId: "iso",
        spaceId,
        userId,
        signal: new AbortController().signal,
      },
    );
    await system.secret.create({
      data: { id: stored.id, userId, kind: "model", ciphertext: stored.ciphertext },
    });
    const credential = await system.userModelCredential.create({
      data: { userId, provider: "openai-compatible", label: "iso probe", secretId: stored.id },
    });
    ids.probeCredentialId = credential.id;
    ids.probeModelId = modelId;
  });
  // Keep the server used by the assignment tests unassigned. This one serves only the event
  // catalog and poll used when the owner creates or updates a watch.
  await step("MCP event server", async () => {
    const server = await system.mcpServer.create({
      data: {
        spaceId,
        userId,
        slug: `iso-events-${rand()}`,
        name: "iso events",
        transport: "streamable_http",
        endpoint: "https://events.example.test/mcp",
        assignments: { create: { spaceId, userId, botId } },
      },
    });
    ids.eventServerId = server.id;
  });
  // Finished meetings of the owner's, with their transcripts. No meeting provider is configured, so
  // none can be made through the API: system inserts in the shape a finished one is left in. The
  // ones sharing or deleting a transcript carry no canary: sharing copies the transcript into a
  // file of the Space, deleting empties it.
  await step("meeting", async () => {
    const turns = (text: string) => JSON.stringify([{ speaker: "iso", startMs: 0, text }]);
    const make = async (key: "meetingId" | "shareMeetingId" | "deleteMeetingId", text: string) => {
      const meeting = await system.meetingSession.create({
        data: {
          spaceId,
          botId,
          userId: owner.userId,
          provider: "iso",
          platform: "zoom",
          status: "ready",
          transcript: turns(text),
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
      });
      ids[key] = meeting.id;
    };
    await make("meetingId", mark("meetingtranscript"));
    await make("shareMeetingId", "iso plain transcript");
    await make("deleteMeetingId", "iso plain transcript");
  });
  // A grant and a comment on the target's page; the page's other children (a revision request, a
  // picture) need a model and stored bytes, and are named through the page (see the exemptions).
  await step("page review", async () => {
    const pageId = ids.pageId;
    if (!pageId) throw new Error("no page");
    const grant = await system.pageGrant.create({
      data: { pageId, recipientEmail: `iso-${rand()}@example.test`, firstVersion: 1 },
    });
    ids.pageGrantId = grant.id;
    const comment = await system.pageComment.create({
      data: {
        pageId,
        authorId: owner.userId,
        version: 1,
        section: "iso",
        body: mark("pagecomment"),
      },
    });
    ids.pageCommentId = comment.id;
  });
  await step("command rule", async () => {
    const id = randomUUID();
    await system.$executeRaw`
      INSERT INTO dozo_command_policies (id, "userId", "spaceId", "botId", computer, words, cwd)
      VALUES (${id}, ${owner.userId}, ${spaceId}, ${botId}, 'hosted', ${[mark("commandrule")]}, '/')`;
    ids.commandRuleId = id;
  });
  // A live share link to the bot. No kind ships yet, so no procedure can make one: system insert.
  await step("share link", async () => {
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    await system.$executeRaw`
      INSERT INTO dozo_share_links (id, "userId", "spaceId", kind, "targetId", "tokenHash", "expiresAt")
      VALUES (${id}, ${owner.userId}, ${spaceId}, 'iso', ${botId}, ${randomUUID()}, ${expiresAt}::timestamptz)`;
    ids.shareLinkId = id;
  });
  // A replay of that reply, published by the owner without its screenshot.
  await step("replay", async () => {
    const id = randomUUID();
    await system.$executeRaw`
      INSERT INTO dozo_replays (id, "userId", "spaceId", "botId", "messageId", steps, fingerprint)
      VALUES (${id}, ${owner.userId}, ${spaceId}, ${botId}, ${ids.replyMessageId!},
        '[{"index":0,"frame":false}]'::jsonb, 'iso')`;
    ids.replayId = id;
  });
  // A line a review added to the bot's notes, already undone: the owner's undo answers it as it
  // is and writes nothing, so the owner's control call does not change the notes mid-sweep. Its
  // review needs a model: system insert.
  await step("learning change", async () => {
    const id = randomUUID();
    await system.$executeRaw`
      INSERT INTO dozo_learning_changes (id, "botId", "spaceId", kind, "after", "undoneAt")
      VALUES (${id}, ${botId}, ${spaceId}, 'add', ${mark("learnednote")}, CURRENT_TIMESTAMP)`;
    ids.learningChangeId = id;
  });
  // A member's pending suggestion for the bot's memory. Proposing one needs a model: system insert.
  await step("memory suggestion", async () => {
    const suggestion = await system.memorySuggestion.create({
      data: { spaceId, botId, proposerUserId: owner.userId, content: mark("memorysuggestion") },
    });
    ids.memorySuggestionId = suggestion.id;
  });
  // A collection with a record. The record carries no canary: a member's save replaces its values
  // while the sweep's reads run; its id shows in a foreign answer all the same.
  await step("collection", async () => {
    const collection = await call<{ id: string }>("collections/create", {
      name: mark("collection"),
      fields: [{ id: "title", name: "Title", type: "text", primary: true }],
    });
    ids.collectionId = collection.id;
    const record = await call<{ id: string }>("collections/records/save", {
      collectionId: collection.id,
      values: { title: "iso record" },
    });
    ids.recordId = record.id;
    // The page shows that list, as a bot's save would connect it: with it the owner's own read and
    // change through the page get through, so a foreigner's refusal is the page's.
    const pageId = ids.pageId;
    if (!pageId) throw new Error("no page");
    const version = await system.pageVersion.findFirstOrThrow({ where: { pageId } });
    const lists = { list: { collection: collection.id, allow: ["update"] } };
    await system.pageVersion.update({
      where: { id: version.id },
      data: { source: `/* page-sources ${JSON.stringify(lists)} */\n${version.source}` },
    });
  });
  // A calendar entry, a day ahead so the generated range holds it: a record of its own collection.
  await step("calendar entry", async () => {
    const entry = await call<{ recordId: string | null }>("calendar/createEntry", {
      title: mark("calendarentry"),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    if (!entry.recordId) throw new Error("no record");
    ids.calendarRecordId = entry.recordId;
  });
  // The collection's pin, not the page's: the sweep's `pages/pin` unpins the page.
  await step("sidebar pin", async () => {
    if (!ids.collectionId) throw new Error("no collection");
    ids.pinId = (await call<{ id: string }>("pins/pin", { collectionId: ids.collectionId })).id;
  });
  // The bot's mailbox: a label through the public API, and a received email, which only inbound
  // mail writes: system insert. So is its address, which the test server (it receives no email)
  // lets nobody claim: with it the owner's change to its approved recipients gets through.
  await step("mail", async () => {
    await system.botEmailAddress.create({ data: { name: `iso-${rand()}`, botId } });
    const label = await call<{ id: string }>("mail/labels/create", {
      mailboxId: botId,
      name: mark("maillabel"),
    });
    ids.mailLabelId = label.id;
    const message = await system.botEmailMessage.create({
      data: {
        spaceId,
        botId,
        key: `iso-${rand()}`,
        fromAddress: "sender@example.test",
        fromName: "Iso sender",
        verified: true,
        to: [],
        cc: [],
        references: [],
        subject: mark("mail"),
        text: "iso mail",
      },
    });
    ids.mailThreadId = message.id;
  });
}
