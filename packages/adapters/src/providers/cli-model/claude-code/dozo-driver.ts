import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { CliModelDriver, CliUsageLimit } from "../../../cli-models/dozo-cli-driver.js";
import { CLAUDE_CODE_COMMAND, claudeCodeEnv } from "./cli.js";
import { CLAUDE_CODE_PROVIDER_ID } from "./provider-id.js";

const CLAUDE_CODE_API = "claude-code-cli";
const DEFAULT_CONTEXT_WINDOW = 200_000;
const DEFAULT_MAX_TOKENS = 32_000;

/** The CLI takes Anthropic's model ids, so Pi's card for the same id supplies the limits. */
export function claudeCodeModel(id: string, models: Models): Model<Api> {
  const card = models.getModel("anthropic", id);
  return {
    id,
    name: card?.name ?? id,
    api: CLAUDE_CODE_API,
    provider: CLAUDE_CODE_PROVIDER_ID,
    baseUrl: "",
    reasoning: card?.reasoning ?? true,
    ...(card?.thinkingLevelMap ? { thinkingLevelMap: card.thinkingLevelMap } : {}),
    input: card?.input ?? ["text", "image"],
    // The operator's own plan pays. With no positive rate normalizePiUsage records a null cost.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: card?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: card?.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
}

/** A reset further away than this is not a reset time the CLI meant. */
const MAX_RESET_MS = 31 * 24 * 60 * 60_000;

/**
 * A `rate_limit_event` whose `rate_limit_info.status` is `rejected`: the account hit its limit.
 * `resetsAt` is in epoch seconds; a value that is not a plausible future time is left out.
 */
function rejectedLimit(event: Record<string, unknown>): CliUsageLimit | undefined {
  if (event.type !== "rate_limit_event") return undefined;
  const info = event.rate_limit_info as { status?: unknown; resetsAt?: unknown } | undefined;
  if (info?.status !== "rejected") return undefined;
  const resetsAt = typeof info.resetsAt === "number" ? info.resetsAt * 1000 : Number.NaN;
  const ahead = resetsAt - Date.now();
  return ahead > 0 && ahead < MAX_RESET_MS ? { resetsAt } : {};
}

/**
 * Claude Code on the person's own computer. `CLAUDE_CONFIG_DIR` is its documented home folder
 * setting; only `loggedIn` is read from `claude auth status --json`; `claude auth login` is its own
 * sign-in, which prints the address to open.
 */
export const claudeCodeDriver: CliModelDriver = {
  provider: CLAUDE_CODE_PROVIDER_ID,
  name: "Claude Code",
  command: CLAUDE_CODE_COMMAND,
  homeEnv: "CLAUDE_CONFIG_DIR",
  args: {
    version: ["--version"],
    status: ["auth", "status", "--json"],
    login: ["auth", "login"],
    logout: ["auth", "logout"],
  },
  loginHosts: ["claude.ai", "claude.com", "anthropic.com"],
  env: (source) => claudeCodeEnv(source),
  modelSource: "anthropic",
  signedIn(stdout) {
    try {
      const loggedIn: unknown = (JSON.parse(stdout) as { loggedIn?: unknown }).loggedIn;
      return typeof loggedIn === "boolean" ? loggedIn : undefined;
    } catch {
      return undefined;
    }
  },
  usageLimit: rejectedLimit,
  models: (models) =>
    models.getModels("anthropic").map((model) => claudeCodeModel(model.id, models)),
  async stream(model, context, options) {
    const { streamClaudeCode } = await import("./stream.js");
    return streamClaudeCode(model, context, options);
  },
};
