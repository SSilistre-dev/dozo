import type { ConnectorCall } from "@rakazo/adapter-kit";
import type { ActionApprovalRule, ApprovalMode, batchActions } from "@rakazo/core";
import {
  clicksBeforeTyping,
  connectorKindFromToolName,
  connectorToolRequiresApproval,
  outsideRunToolRequiresApproval,
  ownComputerSends,
  siteAlwaysAllowed,
  writesRoutinePrompt,
  writesSavedContext,
} from "@rakazo/core";
import { normalizedHttpUrl, urlSite } from "@rakazo/core/egress";
import { MAX_FETCH_URL_LENGTH } from "./approvals/approval-ask.js";
import type { dozoHostedCommandHold } from "./dozo-command-gate.js";
import {
  dozoAlwaysCannotPass,
  dozoHeldInputOnceOnly,
  dozoHostedCommandGate,
  HOSTED_SHELL_TOOL,
} from "./dozo-command-gate.js";
import { lastingWriteHeld, ownerAllowsTool, ownerRulesCount } from "./dozo-lasting-write-card.js";
import { connectorTrustKeys } from "./dozo-run-taint.js";
import { dozoScreenRunChecker } from "./dozo-screen-run.js";
import { dozoSendLimitGate } from "./dozo-send-limit.js";
import { signedInGate } from "./dozo-signed-in-gate.js";
import { dozoTokenRunPlan } from "./dozo-token-run.js";
import { hasBrowserChoice } from "./dozo-user-browser-choice.js";
import { isUserBrowserTool, routesToUserBrowser } from "./dozo-user-browser-gate.js";
import { isPhoneTool, userComputerGate } from "./dozo-user-computer-gate.js";
import { toolEventsFromArg } from "./routines/routine-triggers.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { isRunTainted } from "./runs/assembly/run-context.js";
import type { ToolRequest } from "./runs/tools/run-tool-request.js";
import { USER_COMPUTER_TOOLS } from "./runs/tools/run-tools-user-computer.js";
import { RAKAZO_DOCS_URLS } from "./tools/builtin-skills.prompt.js";
import { watchFromTool } from "./tools/schedule-tools.js";

/**
 * What Dozo's tool gate adds to upstream's (anchored rules in run-tool-gate.ts): the checks for a
 * run outside content entered, which upstream dropped, and the fork's own gates around the plan.
 * Every fact here only adds a question or a check; none lets a call skip one upstream asks.
 */

type Plan = "ask" | "allow" | "judge" | "deny";

/** A call as run-tool-gate.ts has worked it out by the time it plans it. */
interface DozoGateCall {
  name: string;
  args: Record<string, unknown>;
  /** The request held for a screenshot, a fleet write or a settings change. */
  request: Pick<ToolRequest, "heldForApproval" | "settingsChange" | "ignoresAllowRules"> &
    Partial<Pick<ToolRequest, "purchase" | "cardUse" | "loginUse">>;
  mode: ApprovalMode;
  /** The call a person just approved, replayed. */
  approved: boolean;
  viaConnector: boolean;
  toolDiscoveryRead: boolean;
  unidentifiedAction: boolean;
  explicitApproval: boolean;
  attachesScreenshot: boolean;
  approvalToolNames: string[];
  batch: ReturnType<typeof batchActions> | undefined;
  route: ConnectorCall["route"];
  connectorKind: string;
  connectorProviders: string[];
  declaredReadOnlyFor: (toolName: string) => boolean | undefined;
  vettedReadFor: (toolName: string) => boolean;
  /** The checked URL a fetch, a payment request, a page or a URL watch goes to. */
  fetchUrl: string | undefined;
  fetchSite: string | undefined;
  hold: Awaited<ReturnType<typeof dozoHostedCommandHold>>;
}

type DozoGateFacts = Awaited<ReturnType<typeof dozoGateFacts>>;

/** Whether a tool's `on` turns any event on; one it cannot read saves nothing, so asks none. */
export function asksRoutineEvents(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  const parsed = toolEventsFromArg(value);
  if ("error" in parsed) return false;
  const { webhook, git, chat, email, spaceEvents = [], appEvents = [] } = parsed.on;
  return Boolean(webhook || git || chat || email || spaceEvents.length > 0 || appEvents.length > 0);
}

export async function dozoGateFacts(ctx: RunContext, call: DozoGateCall) {
  const { name, args, request, mode, viaConnector, fetchUrl, fetchSite } = call;
  const { trust, state } = ctx;
  const tainted = () => isRunTainted(ctx);

  const watch = name === "schedule_create" ? watchFromTool(args.watch) : undefined;
  const urlWatch = watch?.kind === "http" || watch?.kind === "restock";
  // Unattended shell execution or repeated HTTP requests need a person's approval once;
  // neither an allow rule nor an automatic reviewer may create them.
  const unattendedWatch = watch?.kind === "command" || urlWatch;

  const siteGiven = async (site: string, exactUrlTrusted: boolean) =>
    exactUrlTrusted ||
    (await trust.loadTrustedSites()).has(site) ||
    siteAlwaysAllowed(await trust.loadApprovalRules(), site, name);
  // A fetch or a payment request sends its whole URL, so a site this run was not given is a
  // destination injected text could have picked. A page opened is checked with the computer below.
  const newSite =
    fetchUrl !== undefined &&
    fetchSite !== undefined &&
    name !== "browser_navigate" &&
    !(await siteGiven(
      fetchSite,
      trust.searchResultUrls.has(fetchUrl) ||
        (name === "web_fetch" && RAKAZO_DOCS_URLS.includes(fetchUrl)),
    ));

  // A connector read still sends its arguments to the connector's server. Once outside content
  // entered the run, a read is free only on a connection the run already used before.
  const connectorTrusts = connectorTrustKeys(
    call.batch?.actions,
    call.route,
    call.connectorKind,
    call.connectorProviders,
  );
  const changes = (toolName: string) =>
    connectorToolRequiresApproval(
      toolName,
      call.declaredReadOnlyFor(toolName),
      call.vettedReadFor(toolName),
    );
  // A tool watch repeats its read unattended, so it passes the read check that call would now.
  const watchedTool = watch?.kind === "tool" ? watch.tool : undefined;
  const readTrusts = watchedTool
    ? connectorTrustKeys(
        undefined,
        ctx.tools.connector.get(watchedTool)?.route,
        connectorKindFromToolName(watchedTool, call.connectorProviders),
        call.connectorProviders,
      )
    : viaConnector &&
        !call.toolDiscoveryRead &&
        !call.unidentifiedAction &&
        !call.explicitApproval &&
        !call.approvalToolNames.some(changes)
      ? connectorTrusts
      : undefined;
  const connectorReadGated =
    readTrusts !== undefined &&
    (await tainted()) &&
    !(await trust
      .loadTrustedConnectors()
      .then((trusted) => readTrusts.every((key) => trusted.has(key))));

  const createsRoutine = name === "schedule_create" || name === "create_child_routine";
  const changesMcpWatch = name === "schedule_update" && watchFromTool(args.watch)?.kind === "mcp";
  // An event trigger opens a standing way in for outside text.
  const addsEvents =
    (createsRoutine || name === "schedule_update") &&
    (asksRoutineEvents(args.on) || watch?.kind === "mcp" || changesMcpWatch);
  // A routine's prompt counts as the owner's words when it runs, so the sites it names are ones its
  // runs may fetch.
  const scheduleNamesNewSite =
    (createsRoutine || (name === "schedule_update" && writesRoutinePrompt(args))) &&
    (await tainted()) &&
    (await trust.routineNamesNewSite(routineWords(args)));
  const routineAddsEvents = addsEvents && (await tainted());
  // One written or rewritten after outside content goes through the approval mode like any
  // consequential action: text the bot read must not plant a prompt with the owner's trust.
  const routineWrittenAfterOutside =
    (createsRoutine || addsEvents || (name === "schedule_update" && writesRoutinePrompt(args))) &&
    (await tainted());

  const savedContextWrite = writesSavedContext(name) && (await tainted());

  // Only the approval model reads this, so only Auto looks for outside content here. The page is
  // the one a call opens, or types into: the one the browser last reported.
  const opensPage = name === "browser_navigate" || name === "open_path";
  const pageTarget =
    name === "open_path"
      ? args.path
      : name === "browser_navigate"
        ? args.url
        : name === "browser_act" && !state.pageUrlUncertain && !clicksBeforeTyping(args)
          ? state.pageUrl
          : undefined;
  const pageUrl = typeof pageTarget === "string" ? normalizedHttpUrl(pageTarget) : undefined;
  const pageSite = pageUrl ? urlSite(pageUrl) : undefined;
  const sends = ownComputerSends(name, args);
  const ownComputerReviewed =
    sends !== undefined &&
    mode === "auto" &&
    (await tainted()) &&
    !(
      sends === "page" &&
      pageUrl !== undefined &&
      pageSite !== undefined &&
      // A search result's exact URL may be opened, but what the bot types there goes to a page
      // outside content chose.
      (await siteGiven(pageSite, opensPage && trust.searchResultUrls.has(pageUrl)))
    );
  // A page opened on a new site is judged on its URL, as a fetch is.
  const newPage =
    ownComputerReviewed && opensPage && !!pageSite && pageUrl!.length <= MAX_FETCH_URL_LENGTH;

  const ownerAllows = await ownerAllowsTool(ctx, name);
  const lastingWriteGated = !ownerAllows && (await lastingWriteHeld(ctx, name));
  // Outside text may have asked for these, so an Always allow rule saved for calls the owner asked
  // for does not skip them. The bot owner's own rule still counts for a routine.
  const ignoresAllowRules =
    (routineWrittenAfterOutside && !ownerRulesCount(ctx)) || request.ignoresAllowRules === true;

  return {
    unattendedWatch,
    newSite,
    newPage,
    connectorTrusts,
    /** The connector actions that change something, for the daily send limit. */
    connectorChanges:
      !viaConnector || call.toolDiscoveryRead
        ? 0
        : Number(call.unidentifiedAction) + call.approvalToolNames.filter(changes).length,
    savedContextWrite,
    ownComputerReviewed,
    /** The page a page action types into; none when it may have changed. */
    pageUrl: name === "browser_act" ? pageUrl : undefined,
    lastingWriteGated,
    ignoresAllowRules,
    /** Asked about in every mode but Never ask, and by default whatever upstream's own list says. */
    consequential:
      call.hold !== undefined ||
      unattendedWatch ||
      routineWrittenAfterOutside ||
      newSite ||
      (!viaConnector &&
        call.approvalToolNames.some((toolName) =>
          outsideRunToolRequiresApproval(ctx.run.trigger, toolName),
        )),
    /** A person answers these in Ask and Auto: no allow rule or approval model passes them. */
    mandatory: unattendedWatch || lastingWriteGated,
    /** Outside text only informs the approval model: these go to it in Auto, and nowhere else. */
    reviewOnly:
      connectorReadGated ||
      savedContextWrite ||
      ownComputerReviewed ||
      (Boolean(request.settingsChange) && (await tainted())),
    /** Never ask still asks a person: someone else could have asked for these. */
    steerable:
      mode === "never" &&
      ((call.attachesScreenshot && request.heldForApproval) ||
        lastingWriteGated ||
        (!ownerAllows &&
          (name === "respond_agent_connection" || name === "place_call") &&
          (!ctx.source.ownerStartedRun || (await tainted())))),
    /** No rule the card could save would take effect, or it would pass far more than the card shows. */
    onceOnly:
      (lastingWriteGated && !ownerRulesCount(ctx)) ||
      scheduleNamesNewSite ||
      routineAddsEvents ||
      dozoHeldInputOnceOnly(name, args, call.hold) ||
      dozoAlwaysCannotPass({ batch: call.batch, unattendedWatch, ignoresAllowRules }),
  };
}

/** The text a routine call adds to the prompt: a new one, or what its edits put in. */
function routineWords(args: Record<string, unknown>): string {
  const edits = Array.isArray(args.promptEdits) ? args.promptEdits : [];
  return [args.prompt, ...edits.map((edit) => (edit ? JSON.stringify(edit) : ""))]
    .filter((text): text is string => typeof text === "string")
    .join("\n");
}

/**
 * The rules a call is resolved with. An always-allow for a command prefix, which upstream's card
 * saves, does not pass a command on the bot's computer that goes to a person or comes after outside
 * content: only the member's exact command rule does (dozoHostedCommandHold).
 */
export async function dozoGateRules(
  ctx: RunContext,
  call: Pick<DozoGateCall, "name" | "hold">,
  rules: ActionApprovalRule[],
): Promise<ActionApprovalRule[]> {
  if (call.name !== HOSTED_SHELL_TOOL) return rules;
  if (call.hold !== "person" && !(await isRunTainted(ctx))) return rules;
  return rules.filter((rule) => rule.matchKind !== "command" || rule.effect !== "always_allow");
}

/**
 * The plan for a call: the user's computer, browser and phone have their own gate, everything else
 * upstream's (`upstreamPlan`, given whether a model would judge it), then the member's command
 * rules, then a site its member is signed in to (dozo-signed-in-gate.ts). A run a token's text
 * reached asks a person, and sends past the day's number ask too.
 */
export async function dozoGatePlan(
  ctx: RunContext,
  call: Pick<DozoGateCall, "name" | "args" | "mode" | "viaConnector" | "approved"> &
    Partial<Pick<DozoGateCall, "hold" | "request">>,
  facts: Pick<DozoGateFacts, "connectorChanges">,
  input: {
    resolved: { decision: string; source?: string };
    consequential: boolean;
    checkerConfigured: boolean;
  },
  upstreamPlan: (checkerConfigured: boolean) => Plan,
): Promise<Plan> {
  const { name, args, viaConnector, approved } = call;
  const { resolved, consequential, checkerConfigured } = input;
  const token = { name, args, viaConnector, consequential };
  if (
    USER_COMPUTER_TOOLS.has(name) ||
    isPhoneTool(name) ||
    (await routesToUserBrowser(ctx, name))
  ) {
    const denied = resolved.decision === "deny";
    const computerPlan = await userComputerGate(
      ctx,
      denied,
      name,
      args,
      call.mode,
      checkerConfigured,
    );
    // A rule to ask first still applies after consent to the computer or a site in the chosen browser.
    const asked =
      computerPlan === "allow" &&
      call.mode !== "never" &&
      resolved.source === "require_approval" &&
      (USER_COMPUTER_TOOLS.has(name) || (isUserBrowserTool(name) && hasBrowserChoice(ctx)));
    // A form submit in the bot's own browser on the user's computer counts as one of the day's.
    const plan = await dozoSendLimitGate(
      ctx,
      { name, args, viaConnector: false, connectorChanges: 0, approved },
      asked ? "ask" : computerPlan,
    );
    return dozoTokenRunPlan(ctx, token, plan);
  }
  const plan = await signedInGate(
    ctx,
    { name, args, viaConnector, approved, hold: call.hold, request: call.request },
    await dozoHostedCommandGate(
      ctx,
      name,
      args,
      resolved,
      upstreamPlan(dozoScreenRunChecker(args, checkerConfigured)),
    ),
  );
  // The token gate is inside the limit, so a send that asks takes none of the day's sends.
  return dozoSendLimitGate(
    ctx,
    { name, args, viaConnector, connectorChanges: facts.connectorChanges, approved },
    await dozoTokenRunPlan(ctx, token, plan),
  );
}

/**
 * Past the gate: the site and the connection are now ones the run was given. A search result's
 * exact URL trusts only itself, and so does one the approval model passed on what that URL carries.
 */
export async function dozoTrustPassed(
  ctx: RunContext,
  call: Pick<DozoGateCall, "viaConnector" | "toolDiscoveryRead" | "fetchSite">,
  facts: Pick<DozoGateFacts, "newSite" | "connectorTrusts">,
  passedByReview: boolean,
): Promise<void> {
  if (call.fetchSite && facts.newSite && !passedByReview)
    (await ctx.trust.loadTrustedSites()).add(call.fetchSite);
  if (call.viaConnector && !call.toolDiscoveryRead) {
    const trusted = await ctx.trust.loadTrustedConnectors();
    for (const key of facts.connectorTrusts) trusted.add(key);
  }
}
