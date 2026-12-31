import { ANY_SITE_RULE_VALUE } from "@rakazo/contracts";
import { cloudAgentHttpsUrl } from "./integrations/cloud-agent.js";
import type { ActionApprovalRule } from "./runs/action-approval.js";

/**
 * What the tool gate asks once text from outside the owner entered a run. Upstream dropped these
 * checks; Dozo keeps them on top of upstream's own approvals, so they only ever add a question.
 * The adapters keep the run's state (dozo-run-taint.ts) and apply them (dozo-outside-gate.ts there).
 */

/** Tools a person approves every time: no allow rule, chat or approval model passes them. */
export const DOZO_EXPLICIT_APPROVAL_TOOLS: readonly string[] = [
  // Permanent: the owner sees the exact address before it is theirs for good.
  "claim_email_address",
  // Deletes a recipe that may be shared and cannot be recovered from the run.
  "skill_delete",
  // Calls a stranger in the user's name: the owner sees who, why and what it may say.
  "place_call",
  "respond_agent_connection",
  "set_child_instructions",
];

/**
 * Built-ins that only look, or only speak to the owner: free even when outside text started the
 * run. Anything else, new tools included, is gated there (see outsideRunToolRequiresApproval).
 */
const OUTSIDE_RUN_SAFE_BUILTIN_TOOLS = new Set([
  "ask_user",
  "attach_file",
  "browser_snapshot",
  "cloud_agent_status",
  "computer_observe",
  "get_team_chat_message_link",
  "list_files",
  "user_computer_list",
  "list_bots",
  "list_secrets",
  "message_user",
  "purchase_status",
  "read_email",
  "read_file",
  "read_history",
  "recall_memory",
  "reflect_memory",
  "request_takeover",
  "run_subagent",
  "stop_subagent",
  "schedule_list",
  "schedule_runs",
  "schedule_events",
  "scratchpad_list",
  "search_history",
  "skill_read",
  "task_catalog",
  "web_fetch",
  "web_search",
]);

/**
 * A run a webhook or an email started carries text someone else may have written, so a built-in
 * that changes something is gated there even if the owner's own runs never ask for it. It is gated
 * like any other consequential action: Always allow, the approval model or Never ask can pass it.
 */
export function outsideRunToolRequiresApproval(trigger: string, toolName: string): boolean {
  return trigger === "webhook" && !OUTSIDE_RUN_SAFE_BUILTIN_TOOLS.has(toolName);
}

/**
 * Tools whose results bring in nothing from outside during the run: confirmations of the bot's own
 * writes, the owner's answers, and the product's own saved state (memory, skills, history), which
 * is treated like the conversation already in context; a handler that returns stored outside text
 * marks the run itself. Every other result (pages, search hits, files, connector data, the screen,
 * shell output, other bots) can carry text an attacker wrote. New tools taint by default.
 */
const OWN_STATE_RESULT_TOOLS = new Set([
  "ask_user",
  "get_current_location",
  "send_email",
  "connect_app",
  "claim_email_address",
  "delete_email",
  "diagnose",
  "end_call",
  "feedback",
  "generate_secret",
  // Only confirms the call was placed; what the other side said comes from read_phone_call.
  "place_call",
  "list_bots",
  "list_secrets",
  "message_user",
  "read_history",
  "recall_memory",
  "reflect_memory",
  "remember",
  "render_plot",
  "show_products",
  "request_secret",
  "save_memory",
  "save_page",
  "delete_shared_memory",
  "suggest_team_learning",
  "schedule_cancel",
  "schedule_create",
  "schedule_list",
  "schedule_update",
  "scratchpad_add",
  "scratchpad_list",
  "scratchpad_remove",
  "scratchpad_update",
  "search_history",
  "skill_delete",
  "skill_manage",
  "skill_read",
  "task_catalog",
  "update_preferences",
  "write_file",
]);

export function toolResultTaintsRun(toolName: string): boolean {
  return !OWN_STATE_RESULT_TOOLS.has(toolName);
}

const SAVED_CONTEXT_TOOLS = new Set([
  "remember",
  "save_memory",
  "suggest_team_learning",
  "skill_manage",
]);

/** Whether the call saves text every later run reads as trusted context: a memory or a skill. */
export function writesSavedContext(toolName: string): boolean {
  return SAVED_CONTEXT_TOOLS.has(toolName);
}

/** Page actions that put text or files the bot chose into the page. */
const PAGE_TYPING_KINDS = new Set(["fill", "type", "upload"]);

function actionsOf(args: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(args.actions)
    ? args.actions.filter(
        (action): action is Record<string, unknown> => !!action && typeof action === "object",
      )
    : [];
}

/** The addresses a show_products call writes into its photos and links, as the tool accepts them. */
function productLinks(args: Record<string, unknown>): string[] {
  const items = Array.isArray(args.items) ? args.items : [];
  return items
    .flatMap((item: Record<string, unknown> | null) => [
      item?.href,
      item?.orderHref,
      ...(Array.isArray(item?.images) ? item.images : []),
    ])
    .filter((link): link is string => typeof link === "string" && !!cloudAgentHttpsUrl(link));
}

/**
 * What a call on the bot's own computer could send off it: "page" when it goes to a page's site,
 * which may be one the run was given, "other" when it can reach anything (a command, a browser
 * script, desktop typing, an app opened with a URI, product links). Page clicks, pointer moves,
 * scrolling and opening a file send nothing the bot chose.
 */
export function ownComputerSends(
  toolName: string,
  args: Record<string, unknown>,
): "page" | "other" | undefined {
  switch (toolName) {
    case "shell":
    case "browser_run":
      return "other";
    case "sandbox":
      return args.action === "exec" ? "other" : undefined;
    case "browser_navigate":
      return "page";
    case "open_path":
      // Only an http(s) link opens as a page; anything else is a workspace file.
      return /^https?:\/\//i.test(String(args.path ?? "").trim()) ? "page" : undefined;
    case "browser_act":
      return actionsOf(args).some((action) => PAGE_TYPING_KINDS.has(String(action.kind)))
        ? "page"
        : undefined;
    case "computer_act":
      // Keys can paste or spell out text as well as typing can; only the pointer sends nothing.
      return actionsOf(args).some(
        (action) =>
          action.kind === "type" || action.kind === "key" || String(action.uri ?? "").trim(),
      )
        ? "other"
        : undefined;
    case "launch_app":
      return String(args.uri ?? "").trim() ? "other" : undefined;
    case "show_products":
      return productLinks(args).length > 0 ? "other" : undefined;
    default:
      return undefined;
  }
}

/** A click before what a page action types can leave the page, so the typing lands on another. */
export function clicksBeforeTyping(args: Record<string, unknown>): boolean {
  const kinds = actionsOf(args).map((action) => String(action.kind));
  const firstClick = kinds.indexOf("click");
  return (
    firstClick !== -1 && kinds.slice(firstClick + 1).some((kind) => PAGE_TYPING_KINDS.has(kind))
  );
}

/**
 * Whether a saved rule always allows this site. An every-site allow covers only fetches: other
 * tools send the run's data to the site.
 */
export function siteAlwaysAllowed(
  rules: ActionApprovalRule[],
  site: string,
  toolName?: string,
): boolean {
  return rules.some((rule) => {
    if (rule.effect !== "always_allow" || rule.matchKind !== "site") return false;
    const value = rule.matchValue.toLowerCase();
    return value === ANY_SITE_RULE_VALUE ? toolName === "web_fetch" : value === site;
  });
}
