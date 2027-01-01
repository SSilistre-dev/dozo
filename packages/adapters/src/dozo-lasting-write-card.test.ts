import { beforeEach, describe, expect, it, vi } from "vitest";
import { lastingWriteCard } from "./dozo-lasting-write-card.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";

// Reads the branded approvalDetailLength (dozo/brand/brand.json). Runs on the staged tree.

const SECRET = "sk-test-secret-value";
const SKILL = "---\nname: Invoices\ndescription: Forward invoices\n---\n\nOld step.\n";
const invoices = {
  id: "skill-1",
  userId: "user-1",
  name: "Invoices",
  description: "Forward invoices",
  content: SKILL,
  source: "user",
};
const organization = {
  ...invoices,
  id: "org-skill",
  userId: null,
  organizationId: "org",
  content: SKILL.replace("Old step.", "Organization instructions."),
};
const skills = [invoices, organization];
const readSkill = vi.fn(async ({ where }: { where: { id: string } }) =>
  skills.find((skill) => skill.id === where.id),
);
const prisma = {
  space: {
    findFirst: async () => ({
      organizationId: "org",
      organization: { members: [{ id: "member" }], allowPersonalPlugins: true },
    }),
  },
  $queryRaw: async () => [],
  agentSkill: {
    findMany: async () => skills.map(({ id, name, userId }) => ({ id, name, userId })),
    findFirst: readSkill,
  },
};

const ctx = {
  deps: { prisma },
  run: { spaceId: "space-1", userId: "user-1" },
  // A member's run of another member's bot: the owner's Allow rule is not this run's.
  bot: { userId: "user-2", allSkills: false, allowedSkillIds: [invoices.id] },
  secrets: [SECRET],
} as unknown as RunContext;

function card(name: string, args: Record<string, unknown>, held = true, replay = false) {
  return lastingWriteCard(
    ctx,
    { name, args, nextApprovedTool: replay ? name : undefined } as ToolRequest,
    held,
  );
}

const detail = async (name: string, args: Record<string, unknown>) =>
  (await card(name, args)).summary?.lines.join("\n");

const update = (args: Record<string, unknown>) =>
  detail("skill_manage", { action: "update", ...args });

beforeEach(() => {
  invoices.content = SKILL;
  readSkill.mockClear();
});

describe("lastingWriteCard", () => {
  it("builds nothing for a write the rule did not hold, a delete, or the approved replay", async () => {
    expect(await card("skill_manage", { name: "A" }, false)).toEqual({});
    expect(await card("skill_delete", { name: "A" })).toEqual({});
    expect(await card("schedule_create", { prompt: "x" }, true, true)).toEqual({});
  });

  it("asks once only, under the generic title with the tool's name in words", async () => {
    expect((await card("schedule_create", { prompt: "x" })).summary).toEqual({
      title: "Review before schedule create",
      lines: ["prompt: x"],
      onceOnly: true,
    });
    const titles: (string | undefined)[] = [];
    for (const name of ["skill_manage", "schedule_update"])
      titles.push((await card(name, { name: "A" })).summary?.title);
    expect(titles).toEqual(["Review before skill manage", "Review before schedule update"]);
  });

  it("offers Always allow in the bot owner's run, where the rule it saves counts", async () => {
    const owner = { ...ctx, bot: { userId: "user-1" } } as unknown as RunContext;
    const held = await lastingWriteCard(
      owner,
      { name: "schedule_create", args: { prompt: "x" } } as unknown as ToolRequest,
      true,
    );
    expect(held.summary?.onceOnly).toBe(false);
  });

  it("redacts secrets inside text, lists and objects, short values first", async () => {
    expect(
      await detail("schedule_create", {
        prompt: `Use ${SECRET}`,
        watch: { kind: "tool", tool: "lookup", args: { key: SECRET } },
        tags: [SECRET, "b"],
        timezone: "",
        every: 2,
      }),
    ).toBe(
      [
        'watch: {"kind":"tool","tool":"lookup","args":{"key":"[redacted]"}}',
        'tags: ["[redacted]","b"]',
        "every: 2",
        "prompt: Use [redacted]",
      ].join("\n"),
    );
  });

  it("shows a skill update that replaces the whole SKILL.md as a diff", async () => {
    const content = "---\nname: Invoices\ndescription: Forward invoices\n---\n\nNew step.\n";
    const shown = await update({ name: "Invoices", content });
    expect(shown).toContain("\n- Old step.");
    expect(shown).toContain("\n+ New step.");
    // The diff leaves the unchanged frontmatter out, and removes none of it.
    expect(shown?.startsWith("action: update\nname: Invoices\n… 3 unchanged lines")).toBe(true);
  });

  it("keeps the current description and name when the update leaves them out", async () => {
    const shown = await update({ skillId: "skill-1", body: "New step." });
    // Left out, the description and name stay as they are: the diff removes neither.
    expect(shown).toContain("\n+ New step.");
    expect(shown).not.toMatch(/\n- (?:description|name):/);
  });

  it("never reads a denied skill for a diff by id or through a shared name", async () => {
    // An explicit id takes priority even when the name also matches an allowed skill.
    expect(await update({ skillId: organization.id, name: "Invoices", body: "New step." })).toBe(
      "action: update\nskillId: org-skill\nname: Invoices\nbody: New step.",
    );
    // The caller's own skill wins the name. Allowing its organization namesake grants no access.
    const other = { ...ctx, bot: { ...ctx.bot, allowedSkillIds: [organization.id] } };
    const args: Record<string, unknown> = { action: "update", name: "invoices", body: "New step." };
    const request = { name: "skill_manage", args } as ToolRequest;
    const shown = await lastingWriteCard(other, request, true);
    expect(shown.summary?.lines).toEqual(["action: update", "name: invoices", "body: New step."]);
    expect(readSkill).not.toHaveBeenCalled();
  });

  it("shows the arguments in full when the update would be refused", async () => {
    // A replacement without frontmatter, a rename past the name limit.
    expect(await update({ name: "Invoices", content: "No frontmatter" })).toBe(
      "action: update\nname: Invoices\ncontent: No frontmatter",
    );
    expect(await update({ name: "Invoices", newName: "n".repeat(81) })).toBe(
      `action: update\nname: Invoices\nnewName: ${"n".repeat(81)}`,
    );
    invoices.content = "broken";
    expect(await update({ name: "Invoices", body: "x" })).toBe(
      "action: update\nname: Invoices\nbody: x",
    );
  });

  it("falls back to the new text when the diff is too long to show but the text is not", async () => {
    const old = "o".repeat(15_000);
    invoices.content = `---\nname: Invoices\ndescription: Forward invoices\n---\n\n${old}\n`;
    const body = "n".repeat(15_000);
    expect(await update({ name: "Invoices", body })).toBe(
      `action: update\nname: Invoices\nbody: ${body}`,
    );
  });

  it("refuses a text too long to show whole", async () => {
    expect(await card("schedule_update", { prompt: "x".repeat(20_501) })).toEqual({
      error: { error: "This is too long to show on the approval card; shorten it." },
    });
  });
});
