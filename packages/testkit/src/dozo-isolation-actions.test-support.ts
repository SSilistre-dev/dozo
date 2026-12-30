// Checks where a successful but empty response, or a refusal from an unrelated guard, would
// conceal an authorization error in the general sweep. Run before anyone changes the fixtures.
import type { ComputerStatus, DashboardListOutput } from "@rakazo/contracts";
import { createThreadMessage, storedMessageBlocks } from "@rakazo/db";
import { expect } from "vitest";
import type { IsolationWorld, Person } from "./dozo-isolation.test-support.js";
import { readAnswer, rpc } from "./dozo-isolation.test-support.js";
import type { MatrixTarget } from "./dozo-isolation-inputs.test-support.js";

export type MatrixWorld = IsolationWorld & Record<"P" | "S" | "Bown", MatrixTarget>;

export async function checkCardAccess(world: MatrixWorld) {
  const { app, db, A, B, C, D, E, S } = world;
  const botId = S.ids.secondBotId!;
  const { id: threadId } = await db.thread.findUniqueOrThrow({ where: { botId } });
  const run = await db.run.create({
    data: {
      spaceId: S.spaceId,
      userId: A.userId,
      botId,
      threadId,
      prompt: "iso approval",
      status: "waiting_input",
      trigger: "user",
    },
  });
  const source = { threadId, botId, runId: run.id, role: "bot" as const };
  const ask = await createThreadMessage(db, {
    ...source,
    blocks: [{ kind: "ask", text: "Continue?", status: "pending" }],
  });
  const question = await createThreadMessage(db, {
    ...source,
    blocks: [
      {
        kind: "tool_question",
        question: { source: "iso", message: "Which region?", fields: [] },
        status: "pending",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        publicKey: "iso",
      },
    ],
  });
  const approval = await createThreadMessage(db, {
    ...source,
    blocks: [
      {
        kind: "mcp_approval",
        name: "iso events",
        serverId: S.ids.eventServerId!,
        transport: "streamable_http",
        endpoint: "https://events.example.test/mcp",
        needsOAuth: false,
        status: "pending",
      },
    ],
  });
  const pending = (person: Person) =>
    rpc<DashboardListOutput>(world, person.cookie, "dashboard/list", {}, S.spaceId);
  const dismiss = (person: Person, messageId: string, spaceId = S.spaceId) =>
    readAnswer(app, person.cookie, "dashboard/dismiss", { messageId, blockIndex: 0 }, spaceId);
  const cardId = S.ids.cardMessageId!;
  const list = await pending(A);
  expect(list.items.map((card) => card.messageId)).toEqual(
    expect.arrayContaining([cardId, ask.id, question.id]),
  );
  expect(list.items.find((card) => card.messageId === approval.id)).toMatchObject({
    kind: "mcp_approval",
    canAnswer: true,
  });
  for (const member of [C, D]) {
    // The prompt is in a shared chat but only the run owner can act. Even the existence of the
    // personal connection card is private, including the count and bot picker.
    expect(await pending(member)).toEqual({ items: [], bots: [], pendingCount: 0 });
    expect((await dismiss(member, cardId)).status).toBe(404);
    expect((await dismiss(member, ask.id)).status).toBe(403);
    expect((await dismiss(member, question.id)).status).toBe(403);
    expect((await dismiss(member, approval.id)).status).toBe(403);
  }
  expect((await dismiss(B, ask.id, B.spaceId)).status).toBe(404);
  expect((await dismiss(E, ask.id)).status).toBe(401);
  const state = () => db.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } });
  const blocks = async (id: string) =>
    storedMessageBlocks(await db.message.findUniqueOrThrow({ where: { id } }));
  expect((await state()).status).toBe("waiting_input");
  expect(await blocks(ask.id)).toMatchObject([{ kind: "ask", status: "pending" }]);
  expect(await blocks(question.id)).toMatchObject([{ kind: "tool_question", status: "pending" }]);
  expect(await blocks(cardId)).toMatchObject([{ kind: "app_connect", status: "pending" }]);
  expect(await blocks(approval.id)).toMatchObject([{ kind: "mcp_approval", status: "pending" }]);
  expect((await dismiss(A, approval.id)).status).toBe(200);
  expect(await blocks(approval.id)).toMatchObject([{ kind: "mcp_approval", status: "dismissed" }]);
  expect((await state()).status).toBe("waiting_input");
  const own = await dismiss(A, ask.id);
  expect(own.status).toBe(200);
  expect(JSON.parse(own.text).json.status).toBe("dismissed");
  expect((await state()).status).toBe("cancelled");
  expect(await blocks(ask.id)).toMatchObject([{ kind: "ask", dismissed: true }]);
  const resolved = await rpc<DashboardListOutput>(
    world,
    A.cookie,
    "dashboard/list",
    { botId, status: "resolved" },
    S.spaceId,
  );
  return { askId: ask.id, resolved };
}

export async function checkComputerAccess(world: MatrixWorld) {
  const { app, db, A, B, C, D, E, S, Bown } = world;
  const botId = S.ids.waitBotId!;
  const expectedComputerId = S.ids.eraseComputerId!;
  const target = { botId, expectedComputerId };
  const saved = (id = expectedComputerId) =>
    db.computer.findUniqueOrThrow({
      where: { id },
      include: { homeVersions: true },
    });
  const erase = (person: Person, spaceId = S.spaceId, input = target) =>
    readAnswer(app, person.cookie, "computer/erase", input, spaceId);
  const canErase = async (person: Person) =>
    (await rpc<ComputerStatus>(world, person.cookie, "computer/status", { botId }, S.spaceId))
      .canErase;
  const before = await saved();
  expect(before).toMatchObject({ kind: "fake", scope: "team", controlLeaseId: null });
  expect(await canErase(A)).toBe(true);
  for (const member of [C, D]) {
    expect(await canErase(member)).toBe(false);
    expect((await erase(member)).status).toBe(403);
  }
  expect((await erase(E)).status).toBe(401);
  expect((await erase(B)).status).toBe(401);
  expect((await erase(B, B.spaceId)).status).toBe(404);
  // A real bot the caller owns cannot authorize a different computer.
  const own = await saved(Bown.ids.eraseComputerId!);
  expect(
    (await erase(B, B.spaceId, { botId: Bown.ids.waitBotId!, expectedComputerId })).status,
  ).toBe(409);
  expect(await saved(own.id)).toEqual(own);
  expect(await saved()).toEqual(before);
  // A dedicated machine uses the bot's edit permission instead of the Space owner rule.
  const where = { id: botId };
  const { spaceRole } = await db.bot.findUniqueOrThrow({ where, select: { spaceRole: true } });
  try {
    await db.computer.update({ where: { id: expectedComputerId }, data: { scope: "dedicated" } });
    expect(await canErase(C)).toBe(true);
    await db.bot.update({ where, data: { spaceRole: "user" } });
    const dedicated = await saved();
    expect(await canErase(A)).toBe(true);
    expect(await canErase(C)).toBe(false);
    expect((await erase(C)).status).toBe(403);
    expect(await saved()).toEqual(dedicated);
  } finally {
    await db.computer.update({ where: { id: expectedComputerId }, data: { scope: before.scope } });
    await db.bot.update({ where, data: { spaceRole } });
  }
  return before;
}

export async function checkReplies(world: MatrixWorld) {
  const { A, B, C, P, S, Bown } = world;
  const replies = (person: Person, spaceId: string, input: object) =>
    rpc<{ messages: { id: string }[]; runIds: string[]; nextCursor: number | null }>(
      world,
      person.cookie,
      "threads/replies",
      input,
      spaceId,
    );
  const own = await replies(A, P.spaceId, { botId: P.ids.botId, messageId: P.ids.messageId });
  expect(own.messages.map((row) => row.id)).toContain(P.ids.messageId);
  const runs = await world.db.run.findMany({
    where: { threadId: P.ids.threadId!, sourceMessageId: P.ids.messageId! },
    select: { id: true },
  });
  expect(runs.length).toBeGreaterThan(0);
  expect(own.runIds.sort()).toEqual(runs.map((run) => run.id).sort());
  const empty = { messages: [], runIds: [], nextCursor: null };
  expect(
    await replies(B, B.spaceId, { botId: Bown.ids.botId, messageId: P.ids.messageId }),
  ).toEqual(empty);
  const group = { groupId: S.ids.groupId, messageId: S.ids.groupMessageId };
  expect((await replies(C, S.spaceId, group)).messages.map((row) => row.id)).toContain(
    S.ids.groupMessageId,
  );
  expect(await replies(C, S.spaceId, { ...group, messageId: S.ids.messageId })).toEqual(empty);
  const privateCard = { botId: S.ids.waitBotId, messageId: S.ids.cardMessageId };
  expect((await replies(A, S.spaceId, privateCard)).messages.map((row) => row.id)).toContain(
    S.ids.cardMessageId,
  );
  expect(await replies(C, S.spaceId, privateCard)).toEqual(empty);
  expect(
    await replies(C, S.spaceId, { botId: S.ids.botId, messageId: S.ids.sideMessageId }),
  ).toEqual(empty);
  const side = {
    botId: S.ids.botId,
    sideThreadId: S.ids.sideThreadId,
    messageId: S.ids.sideMessageId,
  };
  expect((await replies(A, S.spaceId, side)).messages.map((row) => row.id)).toContain(
    S.ids.sideMessageId,
  );
  return side;
}

export async function checkConnectionAccess(
  world: MatrixWorld,
  probes: { model: number; mcp: number },
) {
  const { A, B, C, D, S, Bown } = world;
  const model = { credentialId: S.ids.probeCredentialId, modelId: S.ids.probeModelId };
  const test = (person: Person, spaceId: string) =>
    readAnswer(world.app, person.cookie, "models/testCompatibleModel", model, spaceId);
  const before = probes.model;
  expect((await test(B, B.spaceId)).status).toBe(404);
  for (const member of [C, D]) expect((await test(member, S.spaceId)).status).toBe(404);
  const otherModel = await readAnswer(
    world.app,
    B.cookie,
    "models/testCompatibleModel",
    { credentialId: Bown.ids.probeCredentialId, modelId: S.ids.probeModelId },
    B.spaceId,
  );
  expect(otherModel.status).toBe(400);
  expect(probes.model).toBe(before);
  const own = await test(A, S.spaceId);
  expect(own.status).toBe(200);
  expect(JSON.parse(own.text).json).toBe("auth");

  const serverId = S.ids.eventServerId;
  const prior = probes.mcp;
  const types = await rpc<{ name: string }[]>(
    world,
    A.cookie,
    "routines/mcpEventTypes",
    { botId: S.ids.botId, serverId },
    S.spaceId,
  );
  expect(types.map((type) => type.name)).toEqual(["change"]);
  const after = probes.mcp;
  expect(after).toBeGreaterThan(prior);
  for (const member of [C, D]) {
    const foreign = await readAnswer(
      world.app,
      member.cookie,
      "routines/mcpEventTypes",
      { botId: S.ids.botId, serverId },
      S.spaceId,
    );
    expect(foreign.status).toBe(400);
  }
  const watch = { kind: "mcp", mcpEvent: { serverId, name: "change" } };
  for (const [path, input] of [
    ["routines/mcpEventTypes", { botId: Bown.ids.botId, serverId }],
    ["routines/create", { botId: Bown.ids.botId, name: "iso", prompt: "check", watch }],
    ["routines/update", { routineId: Bown.ids.routineId, crons: [], watch }],
  ] as const) {
    const answer = await readAnswer(world.app, B.cookie, path, input, B.spaceId);
    expect(answer.status, path).toBe(400);
    expect(answer.text, path).toContain("MCP server is unavailable");
  }
  expect(probes.mcp).toBe(after);
}
