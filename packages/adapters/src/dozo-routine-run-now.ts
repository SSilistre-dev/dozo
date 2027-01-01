import type { JobPublisher } from "@rakazo/adapter-kit";
import {
  ACTIVE_RUN_STATUSES,
  filterSkillsForBot,
  formatSkillRunPrompt,
  promptInvokesSkill,
  routineSkillSnapshot,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { isPrivateBot, isUniqueViolation, THREAD_LOCK_TRANSACTION_OPTIONS } from "@rakazo/db";
import { parsePlaybook } from "./bots/teaching-session.js";
import { dozoRoutineThread, lockDozoRoutineChat } from "./dozo-routine-chat.js";
import type { RoutineScope } from "./dozo-routine-runs.js";
import { scopedRoutineWhere } from "./dozo-routine-runs.js";
import { routineRunModelPin } from "./models/model-selection.js";
import { routineGroupThreadId, routineHomeThreadId } from "./routines/routine-thread.js";
import { wakeRun } from "./runs/wakeups/wake-run.js";
import { listAgentSkillRecords } from "./tools/skill-tools.js";

const routineSelect = {
  id: true,
  name: true,
  botId: true,
  spaceId: true,
  userId: true,
  memberUserId: true,
  threadId: true,
} as const;

export type RunNowRoutine = {
  id: string;
  name: string;
  botId: string;
  spaceId: string;
  userId: string;
  memberUserId: string | null;
  threadId: string | null;
};

/** The routine a schedule_run_now call names, by id or exact name, among those it reaches. */
export async function findRunNowRoutine(
  prisma: Pick<PrismaClient, "routine">,
  scope: RoutineScope,
  ref: { routineId?: string; name?: string },
): Promise<RunNowRoutine | { error: string }> {
  const routineId = ref.routineId?.trim();
  const name = ref.name?.trim();
  if (!routineId && !name) return { error: "Provide routineId or the exact schedule name to run." };
  const where = scopedRoutineWhere(scope);
  if (!routineId && (await prisma.routine.count({ where: { ...where, name } })) > 1) {
    return { error: `More than one schedule is named "${name}". Pass routineId instead.` };
  }
  const routine = await prisma.routine.findFirst({
    where: { ...where, ...(routineId ? { id: routineId } : { name }) },
    select: routineSelect,
  });
  return routine ?? { error: "Schedule not found." };
}

/** Why the routine cannot start now: it is the calling run's own, or a run of it is not done. */
export async function runNowRefusal(
  prisma: Pick<PrismaClient, "run">,
  routineId: string,
  callingRoutineId: string | null,
): Promise<string | undefined> {
  if (routineId === callingRoutineId) return "A schedule cannot start itself.";
  const active = await prisma.run.findFirst({
    where: { routineId, status: { in: [...ACTIVE_RUN_STATUSES] } },
    select: { id: true },
  });
  return active ? "It is already running." : undefined;
}

/**
 * One run of the routine now, as the person's Run now makes it: in the chat its next scheduled run
 * would use, skills captured with their plugin provenance, its model pinned, committed with trigger
 * "routine", then woken. The nonce makes a replayed call return the run it already made; it keeps
 * the person's Run now key shape, so the Space's unique nonce index covers both.
 */
export async function startRoutineRunNow(
  deps: { prisma: PrismaClient; jobs: Pick<JobPublisher, "enqueue"> },
  input: { routine: RunNowRoutine; userId: string; nonce: string; callingRoutineId: string | null },
): Promise<{ id: string; threadId: string } | { error: string }> {
  const { prisma } = deps;
  const { routine, userId, nonce } = input;
  const actor = { spaceId: routine.spaceId, userId };
  const made = async () => {
    const run = await prisma.run.findFirst({
      where: { ...actor, botId: routine.botId, routineId: routine.id, clientNonce: nonce },
      select: { id: true, threadId: true },
    });
    // A replay must not reveal the previous chat after a mode switch.
    if (run) {
      await prisma.$transaction(
        (tx) => lockDozoRoutineChat(tx, actor, run.threadId),
        THREAD_LOCK_TRANSACTION_OPTIONS,
      );
    }
    return run;
  };
  const earlier = await made();
  if (earlier) return earlier;
  const refused = await runNowRefusal(prisma, routine.id, input.callingRoutineId);
  if (refused) return { error: refused };
  const bot = await prisma.bot.findFirst({
    where: { id: routine.botId, spaceId: routine.spaceId, archivedAt: null },
    select: {
      id: true,
      conversationMode: true,
      allSkills: true,
      allowedSkillIds: true,
      thread: { select: { id: true } },
    },
  });
  if (!bot?.thread) return { error: "Schedule not found." };
  // A formerly shared schedule can still name another member. Only a live group may remain
  // shared in private mode. Never open or create that member's private chat for the caller.
  const otherMember = isPrivateBot(bot) && (routine.memberUserId ?? routine.userId) !== userId;
  const home = otherMember
    ? await routineGroupThreadId(prisma, routine, bot.id, true)
    : await routineHomeThreadId(prisma, routine, bot);
  if (otherMember && (routine.memberUserId || !home)) return { error: "Schedule not found." };
  // A member's routine on a bot that is shared again waits, unseen, until the bot is private.
  if (!home) return { error: "This schedule's chat is hidden while the bot is shared." };
  const { id: threadId } = await dozoRoutineThread(
    deps,
    routine,
    { id: bot.id, conversationMode: bot.conversationMode, thread: bot.thread },
    { id: home },
  );
  // A manual snapshot skips assembly's skill expansion. Capture the caller's taught skill too,
  // with the same private-chat boundary as manualRoutineInstructions.
  const [skills, taught] = await Promise.all([
    listAgentSkillRecords(prisma, { spaceId: routine.spaceId, userId }),
    prisma.taughtSkill.findMany({
      where: {
        spaceId: routine.spaceId,
        botId: bot.id,
        userId,
        status: "saved",
        OR: [
          { memberUserId: null },
          {
            memberUserId: userId,
            space: { threads: { some: { id: threadId, memberUserId: userId } } },
          },
        ],
      },
      select: { name: true, goal: true, playbook: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const run = await prisma
    .$transaction(async (tx) => {
      await lockDozoRoutineChat(tx, actor, threadId);
      const current = await tx.routine.findUnique({
        where: {
          id: routine.id,
          spaceId: routine.spaceId,
          botId: bot.id,
          userId: routine.userId,
          memberUserId: routine.memberUserId,
          threadId: routine.threadId,
        },
        select: { prompt: true, modelProvider: true, modelId: true, thinkingLevel: true },
      });
      if (!current) return null;
      const snapshot = routineSkillSnapshot(current.prompt, filterSkillsForBot(skills, bot));
      const match = taught.find((skill) =>
        promptInvokesSkill(current.prompt, skill.name || skill.goal),
      );
      if (match) {
        const instructions = formatSkillRunPrompt(
          match.name || match.goal.slice(0, 80),
          parsePlaybook(match.playbook),
        );
        snapshot.prompt = `${instructions}\n\n${snapshot.prompt}`;
      }
      return tx.run.create({
        data: {
          spaceId: routine.spaceId,
          botId: bot.id,
          threadId,
          ...snapshot,
          routinePromptSnapshot: true,
          userId,
          status: "queued",
          trigger: "routine",
          routineId: routine.id,
          ...routineRunModelPin(current),
          clientNonce: nonce,
        },
        select: { id: true, threadId: true },
      });
    }, THREAD_LOCK_TRANSACTION_OPTIONS)
    .catch(async (error: unknown) => {
      // A concurrent replay of the same call committed first.
      const raced = isUniqueViolation(error) ? await made() : null;
      if (raced) return raced;
      throw error;
    });
  if (!run) return { error: "Schedule not found." };
  await wakeRun(deps.jobs, run.id);
  return run;
}
