import { wakeRun } from "@rakazo/adapters";
import type { ActionApprovalRule } from "@rakazo/core";
import {
  isApprovalAskBlock,
  resolveActionApprovalForTools,
  SITE_SENDING_TOOLS,
  siteAlwaysAllowed,
  toolAllowsStandingApproval,
} from "@rakazo/core";
import { urlSite } from "@rakazo/core/egress";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  accountPreferencesChangesScope,
  currentBatchStandingApproval,
  dozoCommandComputer,
  listApprovalRules,
  PENDING_ASK_SCAN,
  pendingAskIn,
  readDozoBotTrust,
  readJsonColumn,
  storedBatchActions,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import * as z from "zod";
import type { RouterDeps } from "./router.js";

type Member = { userId: string; spaceId: string };
type Deps = Pick<RouterDeps, "prisma" | "events" | "jobs">;
/** The parts of a stored request this reads; another shape leaves the card to its person. */
const StoredRequest = z
  .object({
    url: z.unknown().optional(),
    watch: z.object({ kind: z.unknown().optional() }).passthrough().optional(),
  })
  .passthrough()
  .nullable();

type Targets = {
  tools: NonNullable<ReturnType<typeof storedBatchActions>>;
  site?: string;
  batch?: true;
};

/**
 * What "Always allow" on a card for this effect saves, as thread-ask.ts saves it: the site of a
 * request to one, else each action of the call. Nothing when it saves no approval rule, or not one
 * for every action: a command (a command rule, which its own gate reads), an action no rule may
 * allow, an unreadable batch, or a connection that changed since the card was shown. Nor for a
 * command or request a routine repeats unattended, which no rule passes: the gate offers no Always
 * allow there, and this holds for a card an earlier release posted too.
 */
export async function alwaysTargets(
  db: Pick<Prisma.TransactionClient, "$queryRaw" | "mcpServer">,
  effect: { id: string; kind: string; request: unknown; batchActions: Prisma.JsonValue },
): Promise<Targets | undefined> {
  if (dozoCommandComputer(effect.kind)) return undefined;
  const request = readJsonColumn(
    StoredRequest,
    effect.request,
    { table: "external_effects", column: "request", id: effect.id },
    "reject",
  );
  const watch = request?.watch?.kind;
  if (watch === "command" || watch === "http") return undefined;
  const url = SITE_SENDING_TOOLS.has(effect.kind) ? request?.url : undefined;
  const site = typeof url === "string" ? urlSite(url) : undefined;
  if (site) return { tools: [effect.kind], site };
  if (effect.kind === "web_fetch") return undefined;
  const actions = storedBatchActions(effect.batchActions, effect.id) ?? [effect.kind];
  if (
    !actions.length ||
    !actions.every((tool) => typeof tool !== "string" || toolAllowsStandingApproval(tool))
  )
    return undefined;
  const current = await currentBatchStandingApproval(db, actions);
  if (current.length !== actions.length) return undefined;
  return { tools: actions, ...(effect.batchActions == null ? {} : { batch: true as const }) };
}

/**
 * Whether the member's rules allow every target by an always-allow rule, as the gate resolves them
 * (resolveActionApprovalForTools): a block or an ask on any of them, or on the batch tool, keeps the
 * card. A connector or category block or ask matches by what only the gate knows (which app a tool
 * belongs to, whether it changes something), so any such rule keeps the card for its person too.
 */
export function rulesPassCard(rules: ActionApprovalRule[], kind: string, targets: Targets) {
  if (
    rules.some(
      (rule) =>
        rule.effect !== "always_allow" &&
        (rule.matchKind === "connector" || rule.matchKind === "category"),
    )
  )
    return false;
  if (targets.site && !siteAlwaysAllowed(rules, targets.site, kind)) return false;
  return (
    resolveActionApprovalForTools({
      tools: targets.tools.map((tool) =>
        typeof tool === "string"
          ? { name: tool }
          : {
              name: tool.path,
              connectionId: tool.connectionId,
              connectionRevision: tool.connectionRevision,
            },
      ),
      wrapper: targets.batch ? { name: kind, forceAsk: true } : undefined,
      site: targets.site,
      rules,
    }).source === "always_allow"
  );
}

/**
 * The member's approval cards waiting in the Space that their rules now pass: their own runs only,
 * and only a card that offers Always allow. The gate offers it only where a rule for what the card
 * names passes the call (dozoAlwaysCannotPass in packages/adapters/src/dozo-command-gate.ts), so a
 * purchase, a saved card or login, an action that asks each time, an unattended watch, a call that
 * ignores allow rules, a token's run or a once-only card is never found. Nor is a card of a bot
 * that now always asks (dozo-bot-trust.ts), posted before it did, nor one that asks about an email's
 * recipients: a rule that allows the tool does not approve them. A card that cannot be read is
 * skipped: it waits for its person.
 */
export async function findRuleCoveredCards(prisma: PrismaClient, member: Member) {
  const runs = await prisma.run.findMany({
    where: { spaceId: member.spaceId, userId: member.userId, status: "waiting_input" },
    select: { id: true, botId: true },
  });
  if (!runs.length) return [];
  // As the gate reads them (run-trust.ts), from the copy that applies in this Space.
  const rules = (await listApprovalRules(prisma, member)) as ActionApprovalRule[];
  const cards: Array<{ runId: string; threadId: string; messageId: string }> = [];
  for (const run of runs) {
    const level = await readDozoBotTrust(prisma, { botId: run.botId, userId: member.userId });
    if (level === "always_ask") continue;
    const messages = await prisma.message.findMany({
      where: { runId: run.id, role: "bot" },
      orderBy: { seq: "desc" },
      take: PENDING_ASK_SCAN,
      select: { id: true, threadId: true, blocks: true },
    });
    const message = messages.find((candidate) => pendingAskIn(candidate));
    const ask = message && pendingAskIn(message)?.ask;
    if (
      !message ||
      !ask?.approvalEffectId ||
      !isApprovalAskBlock(ask) ||
      ask.emailRecipients ||
      !ask.actions?.some((action) => action.id === "always")
    )
      continue;
    const effect = await prisma.externalEffect.findFirst({
      where: {
        id: ask.approvalEffectId,
        runId: run.id,
        spaceId: member.spaceId,
        status: "intended",
      },
      select: { id: true, kind: true, request: true, batchActions: true },
    });
    if (!effect) continue;
    const targets = await bestEffort("read what Always allow saves", alwaysTargets(prisma, effect));
    if (targets && rulesPassCard(rules, effect.kind, targets))
      cards.push({ runId: run.id, threadId: message.threadId, messageId: message.id });
  }
  return cards;
}

/**
 * After the member saves an always-allow rule in a Space: each card of theirs waiting there that
 * the rule now passes is answered Allow once as them, and its run woken, as their own tap would.
 * The answer claims the waiting run and the card's effect, so a second save or a person answering
 * at the same time resolves each card once. Never throws: the rule is already saved.
 */
export async function dozoApproveRuleCards(deps: Deps, member: Member): Promise<void> {
  const cards = await bestEffort(
    "find cards a saved rule passes",
    findRuleCoveredCards(deps.prisma, member),
  );
  for (const card of cards ?? []) {
    const answered = await bestEffort(
      "approve a card a saved rule passes",
      deps.events.answerRunInput({
        ...card,
        spaceId: member.spaceId,
        answeredByUserId: member.userId,
        answer: "allow",
      }),
    );
    if (answered) await wakeRun(deps.jobs, card.runId);
  }
}

/**
 * After "Always allow" on a card: Settings › Rules re-reads on the preferences signal (the rule, or
 * the command rule, it saved), and the member's other cards the rule passes are approved.
 */
export async function dozoAlwaysAnswered(deps: Deps, member: Member): Promise<void> {
  await bestEffort(
    "signal a rule saved from a card",
    deps.events.publishSpaceChange?.(accountPreferencesChangesScope(member.userId), "preferences"),
  );
  await dozoApproveRuleCards(deps, member);
}
