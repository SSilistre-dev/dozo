import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { credentialDigest } from "../secrets/credential-digest.js";
import {
  dozoChatNoticeAllowed,
  dozoDevicesFor,
  readDeviceLevel,
  writeBotNeededOnly,
  writeDeviceLevel,
} from "./dozo-notify-levels.js";

/** A database whose reads all answer `rows`, or fail. */
function db(rows: unknown[] | Error) {
  const queryRaw = vi.fn(async () => {
    if (rows instanceof Error) throw rows;
    return rows;
  });
  return { prisma: { $queryRaw: queryRaw } as unknown as PrismaClient, queryRaw };
}

describe("dozoChatNoticeAllowed", () => {
  it("drops only a reply in the chat of a bot that notifies when needed", async () => {
    const needed = db([{ "?column?": 1 }]);
    const reply = { kind: "completion" as const, botId: "bot-1" };
    expect(await dozoChatNoticeAllowed(needed.prisma, reply, null)).toBe(false);
    expect(await dozoChatNoticeAllowed(needed.prisma, { ...reply, kind: "help" }, null)).toBe(true);
    expect(await dozoChatNoticeAllowed(needed.prisma, reply, "group-1")).toBe(true);
    // Questions and group chats never read the setting.
    expect(needed.queryRaw).toHaveBeenCalledTimes(1);
    expect(await dozoChatNoticeAllowed(db([]).prisma, reply, null)).toBe(true);
  });

  it("lets a reply through when the setting cannot be read", async () => {
    const reply = { kind: "completion" as const, botId: "bot-1" };
    expect(await dozoChatNoticeAllowed(db(new Error("down")).prisma, reply, null)).toBe(true);
  });
});

describe("dozoDevicesFor", () => {
  const phone = { token: "ExponentPushToken[phone]" };
  const tablet = { token: "ExponentPushToken[tablet]" };
  const quiet = db([
    { tokenDigest: credentialDigest(phone.token), level: "needed" },
    { tokenDigest: credentialDigest(tablet.token), level: "off" },
  ]);

  it("keeps each phone to its own level, and one without a level gets everything", async () => {
    const laptop = { token: "ExponentPushToken[other]" };
    expect(
      await dozoDevicesFor(quiet.prisma, "user-1", "completion", [phone, tablet, laptop]),
    ).toEqual([laptop]);
    expect(
      await dozoDevicesFor(quiet.prisma, "user-1", "failure", [phone, tablet, laptop]),
    ).toEqual([phone, laptop]);
  });

  it("reads nothing without a phone and sends to all when the levels cannot be read", async () => {
    const none = db([]);
    expect(await dozoDevicesFor(none.prisma, "user-1", "help", [])).toEqual([]);
    expect(none.queryRaw).not.toHaveBeenCalled();
    expect(
      await dozoDevicesFor(db(new Error("down")).prisma, "user-1", "completion", [tablet]),
    ).toEqual([tablet]);
  });
});

describe("level reads and writes", () => {
  /** Records each statement's text and values, as Prisma's tagged templates receive them. */
  function recorder(rows: unknown[] = []) {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const record = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      statements.push({ sql: strings.join("?").replace(/\s+/g, " ").trim(), values });
      return rows;
    };
    return {
      prisma: { $queryRaw: record, $executeRaw: record } as unknown as PrismaClient,
      statements,
    };
  }

  it("adds and removes a bot's narrowing", async () => {
    const { prisma, statements } = recorder();
    await writeBotNeededOnly(prisma, "bot-1", true);
    await writeBotNeededOnly(prisma, "bot-1", false);
    expect(statements.map((statement) => statement.sql.split(" ")[0])).toEqual([
      "INSERT",
      "DELETE",
    ]);
    expect(statements.every((statement) => statement.values[0] === "bot-1")).toBe(true);
  });

  it("keeps a phone's level under its token's digest, and everything as no row", async () => {
    const { prisma, statements } = recorder();
    const token = "ExponentPushToken[phone]";
    await writeDeviceLevel(prisma, "user-1", token, "off");
    await writeDeviceLevel(prisma, "user-1", token, "all");
    expect(statements.map((statement) => statement.sql.split(" ")[0])).toEqual([
      "INSERT",
      "DELETE",
    ]);
    expect(statements[0]?.values).toEqual(["user-1", credentialDigest(token), "off"]);
    expect(statements.flatMap((statement) => statement.values)).not.toContain(token);
    expect(await readDeviceLevel(prisma, "user-1", token)).toBe("all");
    expect(await readDeviceLevel(recorder([{ level: "needed" }]).prisma, "user-1", token)).toBe(
      "needed",
    );
  });
});
