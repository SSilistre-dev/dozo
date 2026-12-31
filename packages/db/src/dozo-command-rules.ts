import type { DozoCommandComputer, DozoCommandRuleEffect, DozoCommandRuleView } from "@rakazo/core";
import { classifyShellCommand, commandRuleCwd, literalCommandWords } from "@rakazo/core";
import { z } from "zod";
import { OrganizationApprovalError } from "./bots/approval-settings.js";
import type { Prisma, PrismaClient } from "./database/client.js";
import { readJsonColumn } from "./database/json-column.js";
import { organizationPolicyForSpace } from "./spaces/organization-policy.js";

/**
 * The tools whose "Always allow this command" answer saves a command rule here instead of a rule
 * for the whole tool, with the computer each runs on.
 */
const COMMAND_TOOLS: Readonly<Record<string, DozoCommandComputer>> = {
  user_computer_shell: "user",
  shell: "hosted",
};

/** The computer a tool runs commands on, when its approvals save command rules. */
export function dozoCommandComputer(tool: string): DozoCommandComputer | undefined {
  return Object.hasOwn(COMMAND_TOOLS, tool) ? COMMAND_TOOLS[tool] : undefined;
}

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw"> | Prisma.TransactionClient;

type Member = { userId: string; spaceId: string };

export type DozoCommandRuleRow = DozoCommandRuleView & {
  id: string;
  botId: string;
  botName: string;
  words: string[];
  canAllow: boolean;
};

/** Old allows must still qualify for the run's gate. Every block applies on both computers. */
export async function readDozoCommandRules(
  db: Db,
  key: { userId: string; botId: string },
): Promise<DozoCommandRuleView[]> {
  const rules = await db.$queryRaw<DozoCommandRuleView[]>`
    SELECT words, cwd, effect, computer FROM dozo_command_policies
    WHERE "userId" = ${key.userId} AND "botId" = ${key.botId}`;
  return rules.filter((rule) => rule.effect === "block" || mayAllowStoredCommand(rule.words));
}

/**
 * Refuses a lasting allow while the Space's organization has permanent approvals off, as
 * saveApprovalRule refuses its own: kept, it would come back once the organization allows them again.
 */
export async function requirePermanentApprovals(
  tx: Prisma.TransactionClient,
  spaceId: string,
): Promise<void> {
  const { allowPermanentApprovals } = await organizationPolicyForSpace(tx, spaceId);
  if (!allowPermanentApprovals) throw new OrganizationApprovalError("permanent approvals");
}

const ShellRequest = z.object({ command: z.string(), cwd: z.unknown().optional() });

/** A read-only command may have an exact Dozo rule. Other commands must allow standing approval. */
function mayAllowCommand(command: string): boolean {
  const verdict = classifyShellCommand(command);
  return verdict.tier === "safe" || verdict.allowsStandingCommandRule;
}

/** Recheck an older rule before applying, offering or restoring an allow. Keep word boundaries. */
function mayAllowStoredCommand(words: readonly string[]): boolean {
  const command = words.map((word) => (word.includes("'") ? `"${word}"` : `'${word}'`)).join(" ");
  const parsed = literalCommandWords(command);
  if (!parsed || parsed.length !== words.length) return false;
  return parsed.every((word, i) => word === words[i]) && mayAllowCommand(command);
}

/**
 * Saves the rule an "Always allow this command" answer asks for, from the request the card showed,
 * as an exact allow on the computer the card was for. A command that is not one literal program and
 * its words saves nothing: it was allowed once (its card offers no Always allow). A prefix rule kept
 * for the same words becomes the exact allow the member just chose. A block stays a block: the card
 * was shown before it was set, so this answer did not override it.
 */
export async function saveDozoCommandRule(
  tx: Prisma.TransactionClient,
  effect: { id: string; request: unknown },
  owner: Member & { botId: string; computer: DozoCommandComputer },
): Promise<void> {
  const request = readJsonColumn(
    ShellRequest.nullable(),
    effect.request,
    { table: "external_effects", column: "request", id: effect.id },
    { fallback: null },
  );
  const words = request && literalCommandWords(request.command);
  if (!request || !words || !mayAllowCommand(request.command)) return;
  await requirePermanentApprovals(tx, owner.spaceId);
  await tx.$executeRaw`
    INSERT INTO dozo_command_policies ("userId", "spaceId", "botId", computer, words, cwd)
    VALUES (${owner.userId}, ${owner.spaceId}, ${owner.botId}, ${owner.computer},
      ${words}::text[], ${commandRuleCwd(request.cwd)})
    ON CONFLICT ("userId", "botId", computer, words, cwd) DO UPDATE
      SET effect = 'allow', "updatedAt" = CURRENT_TIMESTAMP
      WHERE dozo_command_policies.effect = 'allow_prefix'`;
}

/**
 * What "Always allow" on a command's card saves, in place of an approval rule for the whole tool.
 * False when the answer is another, or the card is not a command's.
 */
export async function saveDozoCommandAnswer(
  tx: Prisma.TransactionClient,
  input: { answer: string; answeredByUserId: string; spaceId: string },
  botId: string,
  effect: { id: string; kind: string; request: unknown },
): Promise<boolean> {
  const computer = input.answer === "always" ? dozoCommandComputer(effect.kind) : undefined;
  if (!computer) return false;
  const { answeredByUserId: userId, spaceId } = input;
  await saveDozoCommandRule(tx, effect, { userId, spaceId, botId, computer });
  return true;
}

/**
 * The member's command rules in one Space, newest first, with the bot each is for and whether the
 * organization lets a rule be set to allow.
 */
export async function listDozoCommandRules(
  db: Db & Pick<PrismaClient, "space">,
  member: Member,
): Promise<DozoCommandRuleRow[]> {
  const rows = await db.$queryRaw<Omit<DozoCommandRuleRow, "canAllow">[]>`
    SELECT r.id, r."botId", b.name AS "botName", r.words, r.cwd, r.effect, r.computer
    FROM dozo_command_policies r JOIN bots b ON b.id = r."botId"
    WHERE r."userId" = ${member.userId} AND r."spaceId" = ${member.spaceId}
    ORDER BY r."createdAt" DESC, r.id DESC`;
  if (!rows.length) return [];
  const { allowPermanentApprovals } = await organizationPolicyForSpace(db, member.spaceId);
  return rows.map((row) => ({
    ...row,
    canAllow: allowPermanentApprovals && mayAllowStoredCommand(row.words),
  }));
}

/** The words and folder of one of the member's rules in the Space; another member's id finds nothing. */
export async function findDozoCommandRule(
  db: Db,
  member: Member,
  id: string,
): Promise<{ words: string[]; cwd: string; canAllow: boolean } | undefined> {
  const rows = await db.$queryRaw<{ words: string[]; cwd: string }[]>`
    SELECT words, cwd FROM dozo_command_policies
    WHERE id = ${id} AND "userId" = ${member.userId} AND "spaceId" = ${member.spaceId}`;
  const row = rows[0];
  return row && { ...row, canAllow: mayAllowStoredCommand(row.words) };
}

/**
 * compat-shim(after v0.49.0)
 * The previous release reads every row of dozo_command_rules as an exact allow, and this one copied
 * its rows here with the same ids. Until the deferred 20270112120100_dozo_drop_command_rules drops
 * that table, a rule removed or turned into anything but an exact allow here is removed there too,
 * so a previous release still running during a deploy, or rolled back to, never allows it. Callers
 * run it first, in the transaction that changes the rule here.
 */
async function retirePreviousRule(db: Db, member: Member, id: string): Promise<void> {
  const [table] = await db.$queryRaw<{ found: boolean }[]>`
    SELECT to_regclass('dozo_command_rules') IS NOT NULL AS found`;
  if (!table?.found) return;
  await db.$executeRaw`
    DELETE FROM dozo_command_rules
    WHERE id = ${id} AND "userId" = ${member.userId} AND "spaceId" = ${member.spaceId}`;
}

/**
 * Changes what one of the member's rules in the Space does, in one transaction with removing its
 * old copy; another member's id changes nothing. Only a block may be set while the organization has
 * permanent approvals off.
 */
export async function updateDozoCommandRule(
  tx: Prisma.TransactionClient,
  member: Member,
  id: string,
  effect: DozoCommandRuleEffect,
): Promise<void> {
  if (effect !== "block") await requirePermanentApprovals(tx, member.spaceId);
  if (effect !== "allow") await retirePreviousRule(tx, member, id);
  await tx.$executeRaw`
    UPDATE dozo_command_policies SET effect = ${effect}, "updatedAt" = CURRENT_TIMESTAMP
    WHERE id = ${id} AND "userId" = ${member.userId} AND "spaceId" = ${member.spaceId}`;
}

/**
 * Removes one of the member's command rules in the Space, in one transaction with its old copy;
 * another member's id removes nothing.
 */
export async function removeDozoCommandRule(
  tx: Prisma.TransactionClient,
  member: Member,
  id: string,
): Promise<void> {
  await retirePreviousRule(tx, member, id);
  await tx.$executeRaw`
    DELETE FROM dozo_command_policies
    WHERE id = ${id} AND "userId" = ${member.userId} AND "spaceId" = ${member.spaceId}`;
}

/** Whether commands that change something on the bot's computer ask this member first. */
export async function readDozoHostedAsks(db: Db, userId: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ hostedAsks: boolean }[]>`
    SELECT "hostedAsks" FROM dozo_command_settings WHERE "userId" = ${userId}`;
  return rows[0]?.hostedAsks ?? false;
}

export async function saveDozoHostedAsks(
  db: Db,
  userId: string,
  hostedAsks: boolean,
): Promise<void> {
  await db.$executeRaw`
    INSERT INTO dozo_command_settings ("userId", "hostedAsks") VALUES (${userId}, ${hostedAsks})
    ON CONFLICT ("userId") DO UPDATE SET "hostedAsks" = EXCLUDED."hostedAsks",
      "updatedAt" = CURRENT_TIMESTAMP`;
}

/** Whether the Space has a computer of its bots' own, so the setting above means something there. */
export async function dozoSpaceHasComputer(db: Db, spaceId: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM computers WHERE "spaceId" = ${spaceId} LIMIT 1`;
  return rows.length > 0;
}
