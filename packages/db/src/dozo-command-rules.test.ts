import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "./database/client.js";
import {
  dozoCommandComputer,
  dozoSpaceHasComputer,
  findDozoCommandRule,
  listDozoCommandRules,
  readDozoCommandRules,
  readDozoHostedAsks,
  removeDozoCommandRule,
  saveDozoCommandAnswer,
  saveDozoCommandRule,
  saveDozoHostedAsks,
  updateDozoCommandRule,
} from "./dozo-command-rules.js";

function fakeDb(rows: unknown[] = [], allowPermanentApprovals = true) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const record = (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join("?"), values });
    return Promise.resolve(rows);
  };
  const space = {
    findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals } }),
  };
  const db = { space, $queryRaw: vi.fn(record), $executeRaw: vi.fn(record) };
  return { db: db as unknown as Prisma.TransactionClient, calls };
}

const owner = { userId: "user-1", spaceId: "space-1", botId: "bot-1", computer: "user" as const };
const member = { userId: "user-1", spaceId: "space-1" };

describe("dozoCommandComputer", () => {
  it("names the computer of each tool whose approvals save command rules", () => {
    expect(dozoCommandComputer("user_computer_shell")).toBe("user");
    expect(dozoCommandComputer("shell")).toBe("hosted");
    expect(dozoCommandComputer("browser_act")).toBeUndefined();
    expect(dozoCommandComputer("toString")).toBeUndefined();
  });
});

describe("saveDozoCommandRule", () => {
  it("saves the command's words and folder for the bot, on the card's computer", async () => {
    const { db, calls } = fakeDb();
    await saveDozoCommandRule(
      db,
      { id: "effect-1", request: { command: "npm test 'build all'", cwd: " ~/app " } },
      { ...owner, computer: "hosted" },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain("INSERT INTO dozo_command_policies");
    expect(calls[0]!.sql).toContain("SET effect = 'allow'");
    expect(calls[0]!.sql).toContain("WHERE dozo_command_policies.effect = 'allow_prefix'");
    expect(calls[0]!.values).toEqual([
      "user-1",
      "space-1",
      "bot-1",
      "hosted",
      ["npm", "test", "build all"],
      "~/app",
    ]);
  });

  it("keeps the home folder as ''", async () => {
    const { db, calls } = fakeDb();
    await saveDozoCommandRule(
      db,
      { id: "effect-1", request: { command: "pytest", cwd: "~" } },
      owner,
    );
    expect(calls[0]!.values.at(-1)).toBe("");
  });

  it("saves nothing for a command it cannot read or a request of another shape", async () => {
    const { db, calls } = fakeDb();
    await saveDozoCommandRule(db, { id: "e", request: { command: "ls; rm -rf ~" } }, owner);
    await saveDozoCommandRule(db, { id: "e", request: { command: "npm test > out" } }, owner);
    await saveDozoCommandRule(db, { id: "e", request: { cmd: "npm test" } }, owner);
    await saveDozoCommandRule(db, { id: "e", request: null }, owner);
    expect(calls).toEqual([]);
  });

  it("saves nothing while the organization has permanent approvals off", async () => {
    const { db, calls } = fakeDb([], false);
    await expect(
      saveDozoCommandRule(db, { id: "e", request: { command: "npm test" } }, owner),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(calls).toEqual([]);
  });

  it("never turns a literal script runner into a standing command rule", async () => {
    const { db, calls } = fakeDb();
    for (const computer of ["user", "hosted"] as const)
      for (const command of ["npm run 'build all'", "make", "node script.js"])
        await saveDozoCommandRule(db, { id: "e", request: { command } }, { ...owner, computer });
    expect(calls).toEqual([]);
  });
});

describe("saveDozoCommandAnswer", () => {
  it("saves a rule only for Always allow on a command's card, and says whether it did", async () => {
    const { db, calls } = fakeDb();
    const answer = (value: string, kind: string) =>
      saveDozoCommandAnswer(
        db,
        { answer: value, answeredByUserId: "user-1", spaceId: "space-1" },
        "bot-1",
        { id: "e", kind, request: { command: "pytest" } },
      );
    expect(await answer("allow", "shell")).toBe(false);
    expect(await answer("always", "send_email")).toBe(false);
    expect(calls).toEqual([]);
    expect(await answer("always", "shell")).toBe(true);
    expect(calls[0]!.values).toEqual(["user-1", "space-1", "bot-1", "hosted", ["pytest"], ""]);
  });
});

describe("readDozoCommandRules", () => {
  it("reads every rule of this member's bot", async () => {
    const rule = { words: ["make"], cwd: "", effect: "block", computer: "user" };
    const { db, calls } = fakeDb([rule]);
    expect(await readDozoCommandRules(db, { userId: "user-1", botId: "bot-1" })).toEqual([rule]);
    expect(calls[0]!.values).toEqual(["user-1", "bot-1"]);
  });

  it("still enforces blocks while ignoring old allows that no longer qualify", async () => {
    const blocked = { words: ["make"], cwd: "", effect: "block", computer: "user" };
    const allowed = { words: ["npm", "test"], cwd: "", effect: "allow", computer: "hosted" };
    const { db } = fakeDb([
      blocked,
      allowed,
      { ...blocked, effect: "allow" },
      { ...blocked, effect: "allow_prefix" },
    ]);
    expect(await readDozoCommandRules(db, { userId: "user-1", botId: "bot-1" })).toEqual([
      blocked,
      allowed,
    ]);
  });
});

describe("the member's rules in the Space", () => {
  it("lists, finds, changes and removes only the member's rules in the Space", async () => {
    const row = { id: "rule-1", botId: "bot-1", botName: "Chef", words: ["pytest"], cwd: "~/app" };
    const { db, calls } = fakeDb([row]);
    expect(await listDozoCommandRules(db, member)).toEqual([{ ...row, canAllow: true }]);
    expect(await listDozoCommandRules(fakeDb([row], false).db, member)).toEqual([
      { ...row, canAllow: false },
    ]);
    expect(await findDozoCommandRule(db, member, "rule-1")).toMatchObject({
      words: ["pytest"],
      cwd: "~/app",
      canAllow: true,
    });
    expect(calls.map((call) => call.values)).toEqual([
      ["user-1", "space-1"],
      ["rule-1", "user-1", "space-1"],
    ]);
    expect(await findDozoCommandRule(fakeDb([]).db, member, "rule-2")).toBeUndefined();
  });

  it("rechecks old rules for the list and for an update, preserving quoted arguments", async () => {
    for (const [words, canAllow] of [
      [["make"], false],
      [["npm", "run", "build all"], false],
      [["git", "add", "Ada's notes"], true],
      [["ls", "src"], true],
      [[], false],
    ] as const) {
      const { db } = fakeDb([{ words }]);
      expect(await listDozoCommandRules(db, member)).toEqual([{ words, canAllow }]);
      expect(await findDozoCommandRule(db, member, "rule")).toEqual({ words, canAllow });
    }
  });

  it("removes a rule, or one that no longer allows exactly, from the previous release's table too", async () => {
    const present = fakeDb([{ found: true }]);
    await updateDozoCommandRule(present.db, member, "rule-1", "block");
    await updateDozoCommandRule(present.db, member, "rule-1", "allow");
    await removeDozoCommandRule(present.db, member, "rule-1");
    expect(present.calls.map((call) => call.sql.replace(/\s+/g, " ").trim().slice(0, 30))).toEqual([
      "SELECT to_regclass('dozo_comma",
      "DELETE FROM dozo_command_rules",
      "UPDATE dozo_command_policies S",
      "UPDATE dozo_command_policies S",
      "SELECT to_regclass('dozo_comma",
      "DELETE FROM dozo_command_rules",
      "DELETE FROM dozo_command_polic",
    ]);
    // The old copy goes first, so no moment exists where only the new rule changed.
    expect(present.calls[1]!.values).toEqual(["rule-1", "user-1", "space-1"]);
    expect(present.calls[2]!.values).toEqual(["block", "rule-1", "user-1", "space-1"]);
    // Once the deferred migration dropped it, nothing more is asked of it.
    const gone = fakeDb([{ found: false }]);
    await removeDozoCommandRule(gone.db, member, "rule-1");
    expect(gone.calls).toHaveLength(2);
    const unknown = fakeDb([]);
    await updateDozoCommandRule(unknown.db, member, "rule-1", "allow_prefix");
    expect(unknown.calls).toHaveLength(2);
  });

  it("only blocks while the organization has permanent approvals off", async () => {
    const { db, calls } = fakeDb([], false);
    for (const effect of ["allow", "allow_prefix"] as const)
      await expect(updateDozoCommandRule(db, member, "rule-1", effect)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(calls).toEqual([]);
    await updateDozoCommandRule(db, member, "rule-1", "block");
    expect(calls.at(-1)!.values).toEqual(["block", "rule-1", "user-1", "space-1"]);
  });
});

describe("the bot's computer setting", () => {
  it("reads false until the member turns it on, and saves it", async () => {
    expect(await readDozoHostedAsks(fakeDb([]).db, "user-1")).toBe(false);
    expect(await readDozoHostedAsks(fakeDb([{ hostedAsks: true }]).db, "user-1")).toBe(true);
    const { db, calls } = fakeDb();
    await saveDozoHostedAsks(db, "user-1", true);
    expect(calls[0]!.values).toEqual(["user-1", true]);
  });

  it("tells whether the Space has a computer", async () => {
    expect(await dozoSpaceHasComputer(fakeDb([{ id: "c" }]).db, "space-1")).toBe(true);
    expect(await dozoSpaceHasComputer(fakeDb([]).db, "space-1")).toBe(false);
  });
});
