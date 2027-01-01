import { describe, expect, it } from "vitest";
import { ISOLATION_EXEMPTIONS } from "./dozo-isolation-exemptions.js";
import { FEATURE_EXEMPTIONS } from "./dozo-isolation-feature-exemptions.js";
import {
  AUTH_ENDPOINT_DATA,
  AUTH_ENDPOINT_EXEMPTIONS,
  HTTP_ROUTE_EXEMPTIONS,
  ROUTE_DATA,
} from "./dozo-isolation-http-exemptions.js";
import type { MatrixTarget } from "./dozo-isolation-inputs.test-support.js";
import {
  contractProcedures,
  generateInputs,
  mixedVariants,
} from "./dozo-isolation-inputs.test-support.js";
import {
  DESIGNED_SHARING,
  DESIGNED_SHARING_SOMETIMES,
  NEVER_SHARED_KINDS,
  OPEN_TO_BOT_USERS,
} from "./dozo-isolation-sharing.js";
import { UNREACHED_EXEMPTIONS } from "./dozo-isolation-unreached-exemptions.js";

// The isolation matrix and the HTTP sweep read these ledgers against a database
// (dozo-isolation-*.postgres.test.ts); a row that cannot mean anything is caught here, offline.

const repeated = (keys: string[]) => keys.filter((key, at) => keys.indexOf(key) !== at);

describe("isolation inputs", () => {
  const target = (label: "P" | "B"): MatrixTarget => ({
    label,
    spaceId: label,
    organizationId: label,
    canaries: [],
    notes: [],
    ids: {
      organizationId: label,
      botId: `${label}-bot`,
      sectionId: `${label}-section`,
      agentSkillId: `${label}-skill`,
      credentialId: `${label}-credential`,
      messageId: `${label}-main`,
      groupId: `${label}-group`,
      groupMessageId: `${label}-group-message`,
      sideThreadId: `${label}-side`,
      sideMessageId: `${label}-side-message`,
      waitBotId: `${label}-idle`,
      eraseComputerId: `${label}-computer`,
      cardMessageId: `${label}-card`,
      eventServerId: `${label}-server`,
      routineId: `${label}-routine`,
      probeCredentialId: `${label}-key`,
      probeModelId: `${label}-model`,
    },
  });
  const foreign = target("P");
  const own = target("B");
  const procedures = contractProcedures();
  const inputs = (path: string, variant?: string) => {
    const procedure = procedures.find((entry) => entry.path === path);
    if (!procedure) throw new Error(`missing procedure ${path}`);
    expect(
      ISOLATION_EXEMPTIONS.filter(
        (row) =>
          row.path === path &&
          (!variant || !row.variant || row.variant === variant) &&
          (row.kind !== "no-target" ||
            row.fields?.some((field) => field === "serverId" || field === "allowedSkillIds")),
      ),
      path,
    ).toEqual([]);
    const generated = generateInputs(procedure, (key) => foreign.ids[key]) ?? [];
    return variant ? generated.filter((entry) => entry.label === variant) : generated;
  };
  const mixed = (path: string) =>
    inputs(path).flatMap((variant) =>
      mixedVariants(variant, foreign, own).map((other) => other.input),
    );

  it("addresses the same private card and the correct messages in each chat", () => {
    expect(inputs("dashboard/list").map((v) => v.input)).toContainEqual({ botId: "P-idle" });
    expect(inputs("dashboard/dismiss").map((v) => v.input)).toContainEqual({
      messageId: "P-card",
      blockIndex: 0,
    });
    expect(inputs("threads/replies").map((v) => v.input)).toEqual(
      expect.arrayContaining([
        { botId: "P-bot", messageId: "P-main" },
        { groupId: "P-group", messageId: "P-group-message" },
        { botId: "P-bot", sideThreadId: "P-side", messageId: "P-side-message" },
      ]),
    );
  });

  it("lets a member move a bot without asking to change its skills or model", () => {
    const [move] = inputs("bots/update", "sectionId");
    expect(move?.input).toEqual({ botId: "P-bot", sectionId: "P-section" });
    expect(mixedVariants(move!, foreign, own).map((other) => other.input)).toEqual(
      expect.arrayContaining([
        { botId: "B-bot", sectionId: "P-section" },
        { botId: "P-bot", sectionId: "B-section" },
      ]),
    );
  });

  it("limits a bot to a seeded skill and swaps the skill independently of the bot", () => {
    // Only the separate model-connection variant is expected to fail for the owner.
    const [update] = inputs("bots/update", "all ids");
    const control = {
      botId: "P-bot",
      sectionId: "P-section",
      allSkills: false,
      allowedSkillIds: ["P-skill"],
    };
    expect(update?.input).toMatchObject(control);
    expect(update?.input).not.toHaveProperty("modelCredentialId");
    expect(mixedVariants(update!, foreign, own).map((other) => other.input)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...control, botId: "B-bot", sectionId: "B-section" }),
        expect.objectContaining({
          ...control,
          sectionId: "B-section",
          allowedSkillIds: ["B-skill"],
        }),
      ]),
    );
  });

  it("sends a valid address to the bulk invitation handler", () => {
    expect(inputs("organizations/invitations/createMany").map((v) => v.input)).toContainEqual({
      organizationId: "P",
      emails: ["probe@example.test"],
    });
  });

  it("can borrow one foreign id while keeping the caller's other ids", () => {
    expect(mixed("computer/erase")).toEqual(
      expect.arrayContaining([
        { botId: "B-idle", expectedComputerId: "P-computer" },
        { botId: "P-idle", expectedComputerId: "B-computer" },
      ]),
    );
    expect(mixed("models/testCompatibleModel")).toContainEqual({
      credentialId: "P-key",
      modelId: "B-model",
    });
    expect(mixed("routines/mcpEventTypes")).toContainEqual({
      botId: "B-bot",
      serverId: "P-server",
    });
    for (const [path, owner] of [
      ["routines/create", { botId: "B-bot" }],
      ["routines/update", { routineId: "B-routine" }],
    ] as const) {
      expect(mixed(path)).toContainEqual(
        expect.objectContaining({
          ...owner,
          crons: [],
          watch: { kind: "mcp", mcpEvent: { serverId: "P-server", name: "change" } },
        }),
      );
      expect(
        inputs(path).some(({ input }) => (input as { crons: string[] }).crons.length > 0),
      ).toBe(true);
    }
  });
});

describe("isolation exemptions", () => {
  it("list each case once, with a reason", () => {
    const keys = ISOLATION_EXEMPTIONS.map(
      (row) => `${row.path} ${row.kind} ${row.variant ?? ""} ${(row.fields ?? []).join(",")}`,
    );
    expect(repeated(keys)).toEqual([]);
    expect(ISOLATION_EXEMPTIONS.filter((row) => !row.reason.trim())).toEqual([]);
    expect(
      ISOLATION_EXEMPTIONS.filter((row) => row.kind === "no-target" && !row.fields?.length),
    ).toEqual([]);
  });

  it("hold the feature and unreached lists, and each unreached row names the code that keeps foreigners out", () => {
    for (const row of [...FEATURE_EXEMPTIONS, ...UNREACHED_EXEMPTIONS])
      expect(ISOLATION_EXEMPTIONS).toContain(row);
    expect(
      UNREACHED_EXEMPTIONS.filter(
        (row) => row.kind !== "unreached" || !/^\S+:\d+ ".+" — .+/s.test(row.verifiedByCode ?? ""),
      ),
    ).toEqual([]);
  });
});

describe("HTTP route ledgers", () => {
  it("list each route once per ledger, with a reason, and say whose credential an owner's call uses", () => {
    for (const ledger of [
      HTTP_ROUTE_EXEMPTIONS,
      AUTH_ENDPOINT_EXEMPTIONS,
      ROUTE_DATA,
      AUTH_ENDPOINT_DATA,
    ]) {
      expect(repeated(ledger.map((row) => row.route))).toEqual([]);
      expect(ledger.filter((row) => !row.reason.trim())).toEqual([]);
    }
    expect(
      [...ROUTE_DATA, ...AUTH_ENDPOINT_DATA].filter(
        (row) => (row.kind === "owner-data" || row.kind === "own-account") && !row.owner,
      ),
    ).toEqual([]);
  });
});

describe("designed sharing", () => {
  it("says why each procedure is open to someone who may not edit the bot", () => {
    expect(Object.entries(OPEN_TO_BOT_USERS).filter(([, reason]) => !reason.trim())).toEqual([]);
  });

  it("never allows a kind that is never shared, and says when a sometimes-shown pair shows", () => {
    const never = new Set(NEVER_SHARED_KINDS);
    const allowed = [
      ...Object.values(DESIGNED_SHARING).flat(),
      ...Object.values(DESIGNED_SHARING_SOMETIMES).flatMap((rows) =>
        rows.flatMap((row) => row.kinds),
      ),
    ];
    expect(allowed.filter((kind) => never.has(kind))).toEqual([]);
    expect(
      Object.values(DESIGNED_SHARING_SOMETIMES)
        .flat()
        .filter((row) => !row.kinds.length || !row.shownWhen.trim() || !row.hiddenWhen.trim()),
    ).toEqual([]);
  });
});
