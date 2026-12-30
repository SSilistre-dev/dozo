import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { ActionApprovalRule } from "@rakazo/core";
import {
  BACKGROUND_HELPER_TRIGGER,
  connectorKindFromToolName,
  HELPER_RESULT_TRIGGER,
  siteAlwaysAllowed,
  toolResultTaintsRun,
} from "@rakazo/core";
import { normalizedHttpUrl, sitesInText, urlSite } from "@rakazo/core/egress";
import type { Prisma } from "@rakazo/db";
import { JsonColumnMismatchError, reportJsonColumnOnce, storedBatchActions } from "@rakazo/db";
import { approvalRequestRoute } from "./approvals/approval-effect.js";
import { appendOutsideText } from "./approvals/review-target-sources.js";
import { argumentGiven } from "./bots/update-bot-patch.js";
import { USER_COMPUTER_TOOLS } from "./computers/host/user-computer-tools.js";
import { savedApprovalRules } from "./dozo-chat-allow.js";
import { historyReplaysOutsideContent, markRunReadOutside } from "./dozo-read-outside.js";
import {
  ROUTINE_APP_DATA_NOTE,
  ROUTINE_RESTOCK_NOTE_START,
  ROUTINE_WATCH_NOTE_START,
} from "./routines/routine-watch.prompt.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { ExecutorDeps } from "./runs/executor/executor-deps.js";
import { CATALOG_APPROVAL_TOOL, PASSED_EFFECT_STATUSES } from "./runs/lifecycle/run-effects.js";
import { BUILTIN_AGENT_TOOL_NAMES } from "./runs/tools/run-tool-selection.js";

/**
 * Whether outside content entered a run, and the sites and connections the run was given. Upstream
 * dropped both; Dozo's gates (dozo-outside-gate.ts, commands, the screen, the user's browser and
 * phone, lasting writes) still read them. `tainted`, `taintedBeyondOwnComputer` and
 * `earlierAttempt` are fields of the run's state, added by anchored rules in run-context.ts.
 */

/** How routineMcpEventNote starts: its payloads come from the server. */
const ROUTINE_MCP_EVENT_NOTE_START = `${ROUTINE_WATCH_NOTE_START}MCP event)`;

type TaintContext = Pick<RunContext, "deps" | "runId" | "state" | "trust">;

/** Whether outside content entered this run, an earlier attempt or a message taken in included. */
export async function isRunTainted(ctx: TaintContext): Promise<boolean> {
  const { state } = ctx;
  // Own-computer output alone still leaves outside messages to check for.
  if (state.taintedBeyondOwnComputer) return true;
  state.earlierAttempt ??= ctx.deps.prisma.attempt
    .count({ where: { runId: ctx.runId } })
    .then((count) => count > 1);
  if ((await state.earlierAttempt) || (await ctx.trust.receivedOutsideMessage())) {
    state.tainted = true;
    state.taintedBeyondOwnComputer = true;
  }
  return state.tainted;
}

/**
 * Marks that outside content reached the run, and keeps its text so Auto Review can tell which
 * targets of a later call only it named. Synchronous, so it also stands in for upstream's
 * recordOutsideText where that is not awaited.
 */
export function markReadOutsideContent(
  ctx: Pick<RunContext, "state">,
  content?: unknown,
  from?: { ownComputer: boolean },
): void {
  const { state } = ctx;
  state.tainted = true;
  markRunReadOutside(state);
  if (!from?.ownComputer) state.taintedBeyondOwnComputer = true;
  if (content !== undefined) state.outsideText = appendOutsideText(state.outsideText, content);
}

/**
 * A tool's result, fresh or replayed after a restart: it marks the run unless the tool only returns
 * the bot's own state. A failed or undefined result still counts, since the call may have read
 * something before it failed. The text is kept either way, as upstream keeps it.
 */
export function noteToolResult(
  ctx: Pick<RunContext, "state">,
  name: string,
  args: Record<string, unknown>,
  result: unknown,
): void {
  // Editing its own profile returns only what this run wrote; a child's is another bot's.
  const ownProfile = name === "update_bot" && !argumentGiven(args.bot_id);
  if (toolResultTaintsRun(name) && !ownProfile) {
    const ownComputer = USER_COMPUTER_TOOLS.has(name) || name === "user_computer_list";
    markReadOutsideContent(ctx, result, { ownComputer });
  } else if (result !== undefined)
    ctx.state.outsideText = appendOutsideText(ctx.state.outsideText, result);
}

/**
 * Whether a run begins as one outside content entered: someone else started it, it is a helper's, a
 * meeting or a watch put outside text in its task, a saved turn is restored (or could not be read),
 * or its history replays a kept tool result.
 */
export function runStartsTainted(input: {
  trigger: string;
  taskPrompt: string;
  ownerStartedRun: boolean;
  /** Its task or history holds a meeting's transcript. */
  meetingText: boolean;
  history: AgentRunRequest["history"];
  saved: { turnCheckpoint?: unknown; checkpointLoadError?: unknown };
}): boolean {
  const { trigger, taskPrompt, saved } = input;
  // The task keeps the event, restock or app note from when the run fired, each with outside text.
  const watched =
    trigger === "routine" &&
    [ROUTINE_MCP_EVENT_NOTE_START, ROUTINE_RESTOCK_NOTE_START, ROUTINE_APP_DATA_NOTE].some((note) =>
      taskPrompt.includes(note),
    );
  return (
    !input.ownerStartedRun ||
    trigger === BACKGROUND_HELPER_TRIGGER ||
    trigger === HELPER_RESULT_TRIGGER ||
    input.meetingText ||
    watched ||
    Boolean(saved.turnCheckpoint) ||
    Boolean(saved.checkpointLoadError) ||
    historyReplaysOutsideContent(input.history)
  );
}

type ConnectorRouteKey = { connectorId?: string; resourceId?: string } | undefined;

/**
 * Read trust for each app a call reaches. Installed APIs are told apart by their resource, since
 * their tool names share a prefix; other connectors by their tool-name kind. Every batch shares one
 * tool, so a batch keys by each action's app: a Gmail batch must not make a later Slack read
 * trusted. An action outside every connected app keys by its own name.
 */
export function connectorTrustKeys(
  batchActions: readonly string[] | undefined,
  route: ConnectorRouteKey,
  connectorKind: string,
  providers: readonly string[],
): string[] {
  const connection =
    route?.connectorId && route.resourceId
      ? `resource:${route.connectorId}:${route.resourceId}`
      : `kind:${connectorKind}`;
  // An empty batch has no known actions. Only a tool without batch metadata trusts its connection.
  if (!batchActions) return [connection];
  const apps = providers.map((provider) => provider.toLowerCase());
  return batchActions.map((name) => {
    const action = name.toLowerCase();
    const app = apps
      .filter((kind) => action === kind || action.startsWith(`${kind}_`))
      .sort((left, right) => right.length - left.length)[0];
    return `${connection}:${app ?? action}`;
  });
}

/**
 * The loaders upstream's createRunTrustLoaders no longer has, spread into what it returns (an
 * anchored rule in run-trust.ts).
 */
export function dozoRunTrustLoaders(
  deps: Pick<ExecutorDeps, "prisma">,
  input: {
    runId: string;
    connectedPlugins: readonly { provider: string }[];
    loadOwnerWords: () => Promise<string>;
    loadApprovalRules: () => Promise<ActionApprovalRule[]>;
  },
) {
  const { runId } = input;
  let sites: Promise<Set<string>> | undefined;
  /** Sites in the owner's own words, and ones a person or a rule passed earlier in the run. */
  const loadTrustedSites = () => {
    sites ??= (async () => {
      const rows = await deps.prisma.externalEffect.findMany({
        where: {
          runId,
          kind: { in: ["web_fetch", "paid_request"] },
          status: { in: PASSED_EFFECT_STATUSES },
        },
        select: { request: true, reviewDecision: true },
      });
      const given = sitesInText(await input.loadOwnerWords());
      for (const row of rows) {
        // Auto Review passed that one URL on what it carried; the owner never gave the site.
        if (row.reviewDecision === "pass") continue;
        const url = (row.request as { url?: unknown } | null)?.url;
        const site = typeof url === "string" ? urlSite(url) : undefined;
        if (site) given.add(site);
      }
      return given;
    })();
    return sites;
  };
  /**
   * A routine's prompt counts as the owner's words when it runs, so naming a site this run was not
   * given trusts it for every later run. A site allowed in this chat is still new to a routine.
   */
  const routineNamesNewSite = async (prompt: string) => {
    const trusted = await loadTrustedSites();
    const rules = savedApprovalRules(await input.loadApprovalRules());
    return [...sitesInText(prompt)].some(
      (site) => !trusted.has(site) && !siteAlwaysAllowed(rules, site),
    );
  };
  let connectors: Promise<Set<string>> | undefined;
  const loadTrustedConnectors = () => {
    const providers = input.connectedPlugins.map((plugin) => plugin.provider);
    connectors ??= deps.prisma.externalEffect
      .findMany({
        where: { runId, status: { in: PASSED_EFFECT_STATUSES } },
        select: { id: true, kind: true, request: true, batchActions: true },
      })
      .then((rows) => {
        const used = rows.filter((row) => !BUILTIN_AGENT_TOOL_NAMES.has(row.kind));
        return new Set(used.flatMap((row) => effectTrustKeys(row, providers)));
      });
    return connectors;
  };
  return {
    loadTrustedSites,
    routineNamesNewSite,
    loadTrustedConnectors,
    /** Exact URLs a web search returned: the search index chose them, not text in this run. */
    searchResultUrls: new Set<string>(),
  };
}

/** Remembers a web search's result addresses as ones the run was given, and hands the result on. */
export function noteSearchResults<Found extends object>(
  ctx: Pick<RunContext, "trust">,
  found: Found,
): Found {
  const results = (found as { results?: unknown }).results;
  for (const hit of Array.isArray(results) ? (results as { url?: unknown }[]) : []) {
    const url = typeof hit?.url === "string" ? normalizedHttpUrl(hit.url) : undefined;
    if (url) ctx.trust.searchResultUrls.add(url);
  }
  return found;
}

/**
 * Whether the run was given this address, for a fetch with no card of its own (a page's picture):
 * a search result, a site the owner named or always allows, or one web_fetch already passed.
 */
export async function dozoAddressGiven(
  ctx: Pick<RunContext, "deps" | "runId" | "trust">,
  url: string,
  site: string,
  rules: ActionApprovalRule[],
): Promise<boolean> {
  if (ctx.trust.searchResultUrls.has(url)) return true;
  if ((await ctx.trust.loadTrustedSites()).has(site)) return true;
  if (siteAlwaysAllowed(rules, site, "web_fetch")) return true;
  const fetched = await ctx.deps.prisma.externalEffect.findFirst({
    where: {
      runId: ctx.runId,
      kind: "web_fetch",
      status: { in: PASSED_EFFECT_STATUSES },
      request: { path: ["url"], equals: url },
    },
    select: { id: true },
  });
  return fetched !== null;
}

function effectTrustKeys(
  row: { id: string; kind: string; request: unknown; batchActions: Prisma.JsonValue },
  providers: string[],
): string[] {
  try {
    const actions = storedBatchActions(row.batchActions, row.id)?.map((action) =>
      typeof action === "string" ? action : action.path,
    );
    const route = approvalRequestRoute(row.request, CATALOG_APPROVAL_TOOL);
    return connectorTrustKeys(
      actions,
      route,
      connectorKindFromToolName(row.kind, providers),
      providers,
    );
  } catch (error) {
    if (!(error instanceof JsonColumnMismatchError)) throw error;
    reportJsonColumnOnce("Skipping connector trust for invalid batch actions", error.row);
    return [];
  }
}
