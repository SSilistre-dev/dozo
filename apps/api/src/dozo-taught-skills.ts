import { SandboxAllowanceUsedError } from "@rakazo/adapter-kit";
import type { TeachKeyOrder } from "@rakazo/adapters";
import {
  botForMember,
  emptyRecording,
  parsePlaybook,
  recordTeachingKeys,
  rejectSkillSuggestion,
  sandboxAllowanceUsedUp,
} from "@rakazo/adapters";
import type { Actor, DozoTeachValueDecision } from "@rakazo/contracts";
import {
  applyValueDecisions,
  ClientError,
  forgetTeachTyping,
  savedSkillLiterals,
  teachTypingForgotten,
  withClickTargets,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  assertEditableBotInSpace,
  canViewBot,
  IsolationError,
  takeTeachValues,
  taughtSkillChatId,
  taughtSkillVisibleWhere,
} from "@rakazo/db";
import type { TaughtSkillsDeps } from "./bots/taught-skills.js";
import { createTaughtSkillsService as createUpstreamTaughtSkillsService } from "./bots/taught-skills.js";
import { rewriteCardEvents } from "./dozo-taught-skills-card.js";
import { forgetBeforeReading } from "./dozo-taught-skills-forget.js";
import type { TeachSaveEdit } from "./dozo-taught-skills-recording.js";
import {
  checkTeachLabels,
  keptTeachClicks,
  SKILL_CHANGED,
  SKILL_NOT_DRAFT,
  teachRecordingOf,
} from "./dozo-taught-skills-recording.js";

export { FORGET_PAGE, forgetOldTeachTyping } from "./dozo-taught-skills-forget.js";
export {
  checkTeachLabels,
  keptTeachClicks,
  SKILL_CHANGED,
  SKILL_NOT_DRAFT,
  TEACH_RECORDING_UNREADABLE,
  teachRecordingOf,
  teachTargetId,
} from "./dozo-taught-skills-recording.js";

/**
 * The skill, for someone who may change it by the rule upstream's own edit has: the saves here
 * commit before upstream's service is called, so they check it themselves.
 */
async function skillToChange(tx: Prisma.TransactionClient, actor: Actor, skillId: string) {
  const skill = await tx.taughtSkill.findFirst({
    where: { id: skillId, spaceId: actor.spaceId, ...taughtSkillVisibleWhere(actor.userId) },
  });
  if (!skill) throw new IsolationError();
  // A skill taught on a member's own computer is theirs to change while they see the bot.
  if (skill.memberUserId !== actor.userId) await assertEditableBotInSpace(tx, actor, skill.botId);
  else if (!(await canViewBot(tx, actor, skill.botId))) throw new IsolationError();
  return skill;
}

/**
 * Upstream's taught-skills service under the same name, with three changes: reading skills first
 * forgets what is typed in any the previous release left with it (`forgetOldTeachTyping`),
 * teaching on a plan with no computer time left is refused before any of the person's runs is
 * cancelled, and every save, in one transaction, applies the teacher's decisions to the values
 * typed, says in each kept click's step what it hit, forgets the values and the clicks'
 * pictures, and keeps nothing typed or clicked in the recording.
 */
export function createTaughtSkillsService(deps: TaughtSkillsDeps) {
  const upstream = createUpstreamTaughtSkillsService(deps);
  return {
    ...upstream,

    async list(actor: Actor, botId: string) {
      await forgetBeforeReading(deps.prisma, { spaceId: actor.spaceId, botId });
      return upstream.list(actor, botId);
    },

    async get(actor: Actor, skillId: string) {
      await forgetBeforeReading(deps.prisma, { spaceId: actor.spaceId, skillId });
      return upstream.get(actor, skillId);
    },

    /** Keys typed in a row while teaching, recorded with one check and one write, in order. */
    recordKeys(actor: Actor, botId: string, keys: string[], order?: TeachKeyOrder) {
      return recordTeachingKeys(deps, actor, botId, keys, order);
    },

    async start(actor: Actor, botId: string, goal: string) {
      // On a private bot each person teaches on their own computer.
      const bot = await botForMember(deps.prisma, botId, actor.userId);
      const computer = bot?.spaceId === actor.spaceId ? bot.computer : null;
      // Only a computer teaching would start; a running one costs nothing new.
      if (computer && (computer.state !== "running" || !computer.providerRef)) {
        const kind = (await deps.sandbox.provisionKind?.(computer.homeKey)) ?? computer.kind;
        if (await sandboxAllowanceUsedUp(deps, { spaceId: computer.spaceId, kind })) {
          throw new SandboxAllowanceUsedError();
        }
      }
      return upstream.start(actor, botId, goal);
    },

    /**
     * Saves the skill. Only the person who taught a draft decides about its values (anyone else
     * sends none, and upstream's rules apply); a value with no decision becomes an input. The
     * card and the thread follow the commit and carry only placeholders, names and the text the
     * teacher chose to keep.
     */
    async save(actor: Actor, skillId: string, name?: string, edit?: TeachSaveEdit) {
      const decisions = edit?.decisions ?? {};
      const decides = Object.keys(decisions).length > 0;
      const row = await deps.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT id FROM taught_skills WHERE id = ${skillId} AND "spaceId" = ${actor.spaceId}
          FOR UPDATE`;
        const skill = await skillToChange(tx, actor, skillId);
        if (skill.status !== "draft" && skill.status !== "saved") {
          throw new ClientError("BAD_REQUEST", "Finish recording before saving");
        }
        const teacher = skill.userId === actor.userId;
        if (decides && !teacher) {
          throw new ClientError(
            "FORBIDDEN",
            "Only the person who taught this skill can decide about its values",
          );
        }
        // The values are forgotten once saved: the decisions would apply to nothing.
        if (decides && skill.status !== "draft") {
          throw new ClientError("CONFLICT", "This skill is already saved", SKILL_NOT_DRAFT);
        }
        const stored = await takeTeachValues(tx, skill.id);
        const own = teacher && skill.status === "draft" && stored?.userId === actor.userId;
        const values = own ? stored.values : [];
        checkTeachLabels(edit?.labels, own ? stored.images : []);
        const playbook = edit?.playbook ?? parsePlaybook(skill.playbook);
        // Someone else gets the skill without the recording, so only the teacher's is read.
        const recording = teacher ? teachRecordingOf(skill) : emptyRecording();
        const decided = values.length ? applyValueDecisions(playbook, values, decisions) : playbook;
        // Upstream's parse keeps only its own keys: the clicks' windows are gone with it.
        const clicks =
          teacher && skill.status === "draft"
            ? keptTeachClicks(skill.id, skill.recording, recording.events, {
                ...edit,
                decisions,
              })
            : [];
        return tx.taughtSkill.update({
          where: { id: skill.id },
          data: {
            userId: actor.userId,
            // Someone else takes the skill over without the recording, as upstream hands it over.
            recording: (teacher
              ? forgetTeachTyping(recording, teachTypingForgotten(skill.recording))
              : emptyRecording()) as never,
            status: "saved",
            name: name ?? (skill.name || skill.goal.slice(0, 80)),
            playbook: (clicks.length
              ? withClickTargets(decided, recording.events, clicks)
              : decided) as never,
          },
        });
      });
      // Upstream's edit of a saved skill rewrites the same fields and updates the draft card.
      const saved = await upstream.updateDraft(actor, skillId, {
        name: row.name,
        playbook: parsePlaybook(row.playbook),
      });
      const threadId = await taughtSkillChatId(deps.prisma, row);
      if (threadId) {
        await deps.events.append({
          spaceId: actor.spaceId,
          threadId,
          botId: row.botId,
          type: "skill.saved",
          payload: { skillId: row.id, name: row.name },
        });
      }
      return saved;
    },

    /**
     * Deletes the skill as upstream does. A skill a learning review suggested and the owner
     * deletes (its card's Delete, or the skills list) is not suggested again: a draft or saved
     * skill is deleted and turned down in one transaction, so neither happens without the other,
     * and the first of two deletes records it. A live recording, never a suggestion, is ended
     * by upstream alone.
     */
    async remove(actor: Actor, skillId: string) {
      const skill = await deps.prisma.taughtSkill.findFirst({
        where: { id: skillId, spaceId: actor.spaceId },
        select: { id: true, botId: true, spaceId: true, name: true, goal: true, status: true },
      });
      if (!skill) throw new IsolationError();
      if (skill.status !== "draft" && skill.status !== "saved") {
        return upstream.remove(actor, skillId);
      }
      const { goal, status: _status, ...suggested } = skill;
      return deps.prisma.$transaction(async (tx) => {
        await rejectSkillSuggestion(tx, {
          ...suggested,
          name: suggested.name || goal.slice(0, 80),
        });
        // Upstream's delete of a draft or saved skill reads and deletes its row, nothing else.
        return createUpstreamTaughtSkillsService({ ...deps, prisma: tx as PrismaClient }).remove(
          actor,
          skillId,
        );
      });
    },

    /**
     * Decides about the values a skill saved by an older release keeps verbatim in its steps,
     * as the teacher of a draft does: an input, a hidden input, text kept as typed, or removed.
     * Whoever may edit the skill may (and then owns it, as upstream's edit does); its steps are
     * already shown to all of them. `steps` are those the person saw: a skill changed since is
     * refused, so no decision lands on another value. One transaction writes the steps and
     * forgets anything typed left in the recording; the draft card follows the commit with what
     * was saved.
     */
    async decideSavedValues(
      actor: Actor,
      skillId: string,
      input: { steps: string[]; decisions: Record<string, DozoTeachValueDecision> },
    ) {
      const row = await deps.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT id FROM taught_skills WHERE id = ${skillId} AND "spaceId" = ${actor.spaceId}
          FOR UPDATE`;
        const skill = await skillToChange(tx, actor, skillId);
        if (skill.status !== "saved") {
          throw new ClientError("BAD_REQUEST", "Only a saved skill's steps are decided here");
        }
        const playbook = parsePlaybook(skill.playbook);
        if (JSON.stringify(playbook.steps) !== JSON.stringify(input.steps)) {
          throw new ClientError("CONFLICT", "This skill changed. Open it again.", SKILL_CHANGED);
        }
        const literals = savedSkillLiterals(playbook);
        const teacher = skill.userId === actor.userId;
        const decided = applyValueDecisions(literals.playbook, literals.values, input.decisions);
        await rewriteCardEvents(tx, skill, decided);
        return tx.taughtSkill.update({
          where: { id: skill.id },
          data: {
            userId: actor.userId,
            recording: (teacher
              ? forgetTeachTyping(teachRecordingOf(skill), teachTypingForgotten(skill.recording))
              : emptyRecording()) as never,
            playbook: decided as never,
          },
        });
      });
      return upstream.updateDraft(actor, skillId, {
        name: row.name,
        playbook: parsePlaybook(row.playbook),
      });
    },
  };
}
