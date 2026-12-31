import type { AgentRunRequest } from "@rakazo/adapter-kit";
import {
  builtinAgentTools,
  CLOUD_COMPUTER_TOOL_NAMES,
  connectedPluginsInstruction,
  currentTurnDataPrompt,
  diskNoteInstruction,
  formatRecalledMemory,
  historyWithRecall,
  noCloudComputerInstruction,
  PiAgentRuntime,
  runIdentityInstruction,
  runReplyGuidance,
  taughtSkillsInstruction,
  userTurnInstructions,
} from "@rakazo/adapters";
import type { BenchCall, Component, ScriptedReply } from "./dozo-token-bench-fake.js";
import { COMPONENTS, FAKE_PROVIDER, fakeModelFetch } from "./dozo-token-bench-fake.js";
import type { EvalPricing } from "./measurement.js";
import { measureCalls } from "./measurement.js";

export type { BenchCall, ScriptedReply, WireBody } from "./dozo-token-bench-fake.js";
export {
  COMPONENTS,
  fakeModelFetch,
  fakeUsage,
  prefixText,
  requestComponents,
  resolveReply,
  tokensOf,
} from "./dozo-token-bench-fake.js";

/**
 * Offline token benchmark. A fixed task set runs through the real Pi runtime; only the model
 * endpoint is fake. The fake counts tokens from the request body it is sent and models a prefix
 * cache, so the numbers move when what Dozo sends changes, and never with the network.
 */
const BENCH_VERSION = "dozo-token-bench-v9";

type BenchTurn = {
  prompt: string;
  /** What the server would recall for this turn, placed in the history where the server puts it. */
  recalled?: string[];
  /** The model's replies for this turn, in order; an exhausted script answers "Done." */
  replies: ScriptedReply[];
  /** The order the database returns the task's records in this turn (indexes into them). */
  recordOrder?: number[];
  /** The bot computer's disk as last measured before this turn, in GB. */
  disk?: { usedGb: number; freeGb: number };
};

/** A saved row the server lists in the system prompt: a taught skill or a connected plugin. */
export type BenchRecord = { id: string; createdAt: string; name: string };

export type BenchTask = {
  id: string;
  kind: "short-chat" | "long-tool-result" | "multi-page" | "long-history" | "memory-recall";
  history?: AgentRunRequest["history"];
  /** The bot's memory file, which the server sends with each turn's prompt. */
  memoryContext?: string;
  /** Taught skills and connected plugins, which the server reads from the database every turn. */
  records?: BenchRecord[];
  turns: BenchTurn[];
  /** Deterministic tool output by tool name and arguments. */
  toolResult?: (name: string, args: Record<string, unknown>) => unknown;
  /** "none": the plan has no computer hours, so the run is sent without the computer's tools. */
  computer?: "none";
};

/**
 * The records as the server lists them, from the rows in the order the database returned them:
 * sorted by creation time, then id, as the brand rules make both queries do.
 */
export function listedRecords(records: BenchRecord[], order?: number[]) {
  return (order ?? records.map((_, i) => i))
    .map((i) => records[i]!)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** A typical system prompt: every built-in tool offered, rendered from fixed placeholders. */
export function benchInstructions(
  records?: BenchRecord[],
  disk?: BenchTurn["disk"],
  /** Whether the history carries recalled memory (the bench has no compacted summaries). */
  historicalContext = false,
  /** The run has no computer: the tools it was offered, for the guidance that replaces it. */
  noComputer?: ReadonlySet<string>,
) {
  return userTurnInstructions({
    botInstructions: runIdentityInstruction(
      { name: "Bench", description: "Helps with research.", instructions: "Answer briefly." },
      "user",
    ),
    groupContext: undefined,
    messagingContext: undefined,
    currentTurnDataInPrompt: true,
    hasHistoricalContext: historicalContext,
    historyRetrievalEnabled: true,
    computerInstruction: noComputer
      ? noCloudComputerInstruction({ userComputer: undefined, offered: noComputer })
      : disk
        ? (diskNoteInstruction({
            diskUsedBytes: BigInt(Math.round(disk.usedGb * 1e9)),
            diskFreeBytes: BigInt(Math.round(disk.freeGb * 1e9)),
          }) ?? "")
        : "",
    pageBrowserAllowed: !noComputer,
    disabledBuiltinTools: noComputer ? CLOUD_COMPUTER_TOOL_NAMES : undefined,
    workspaceInstruction: "",
    agentEnvironmentInstruction: undefined,
    botDirectory: undefined,
    pluginLine: records
      ? connectedPluginsInstruction(
          records.map((r) => ({ displayName: r.name, connectorId: "mcp", provider: r.id })),
        )
      : undefined,
    agentSkillsLine: undefined,
    taughtSkillsLine: records
      ? taughtSkillsInstruction(records.map((r) => ({ name: r.name, whenToUse: r.name })))
      : undefined,
    replyGuidance: runReplyGuidance("user"),
  })
    .filter((part): part is string => Boolean(part))
    .join("\n\n");
}

export const BENCH_MODEL: AgentRunRequest["model"] = {
  provider: "openai-compatible",
  id: "bench",
  baseUrl: "http://127.0.0.1:9/v1",
  allowPrivateEndpoint: true,
  contextWindow: 128_000,
  maxTokens: 4096,
  cacheCapabilities: { scope: "connection", minimumTokens: FAKE_PROVIDER.minimumTokens },
};

const sum = (values: Array<number | null>) =>
  values.every((v) => v !== null) ? values.reduce<number>((n, v) => n + v!, 0) : null;

/** Runs one task: its turns in order on one bot and thread, history carried between turns. */
export async function runBenchTask(task: BenchTask, pricing?: EvalPricing) {
  const calls: BenchCall[] = [];
  const script = task.turns.flatMap((turn) => turn.replies);
  const runtime = new PiAgentRuntime({ modelFetch: fakeModelFetch(script, calls) });
  const history: AgentRunRequest["history"] = [...(task.history ?? [])];
  const tools =
    task.computer === "none"
      ? builtinAgentTools.filter((tool) => !CLOUD_COMPUTER_TOOL_NAMES.has(tool.name))
      : builtinAgentTools;
  const noComputer = task.computer === "none" ? new Set(tools.map((tool) => tool.name)) : undefined;
  for (const [index, turn] of task.turns.entries()) {
    const recalled = turn.recalled?.length
      ? [
          {
            role: "user" as const,
            content: formatRecalledMemory(turn.recalled.map((memory) => ({ memory }))),
          },
        ]
      : [];
    const records = task.records && listedRecords(task.records, turn.recordOrder);
    const memory = currentTurnDataPrompt(task.memoryContext);
    const instructions = benchInstructions(records, turn.disk, recalled.length > 0, noComputer);
    let answer = "";
    for await (const event of runtime.run(
      {
        botId: "bench-bot",
        threadId: `bench-${task.id}`,
        runId: `bench-${task.id}-${index + 1}`,
        prompt: memory ? `${turn.prompt}\n\n${memory}` : turn.prompt,
        instructions,
        history: historyWithRecall([], history, recalled),
        tools,
        model: BENCH_MODEL,
        executeTool: async (name, args) =>
          task.toolResult?.(name, args) ?? { ok: true, note: `No fixture output for ${name}` },
      },
      { signal: AbortSignal.timeout(30_000) },
    )) {
      if (event.type === "done") answer = event.text ?? "";
    }
    const id = `${task.id}-turn-${index + 1}`;
    history.push(
      { id: `${id}-user`, role: "user", content: turn.prompt },
      { id: `${id}-bot`, role: "assistant", content: answer },
    );
  }
  // The fake reports every bucket on every call, so these sums are never partial.
  const total = (key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
    calls.reduce((n, call) => n + Number(call[key]), 0);
  return {
    id: task.id,
    kind: task.kind,
    modelCalls: calls.length,
    inputTokens: total("inputTokens"),
    outputTokens: total("outputTokens"),
    cacheReadTokens: total("cacheReadTokens"),
    cacheWriteTokens: total("cacheWriteTokens"),
    costUsd: measureCalls(calls, pricing).costUsd,
    components: Object.fromEntries(
      COMPONENTS.map((c) => [c, calls.reduce((n, call) => n + call.components[c], 0)]),
    ) as Record<Component, number>,
  };
}

type BenchTaskResult = Awaited<ReturnType<typeof runBenchTask>>;

export async function runTokenBench(tasks: readonly BenchTask[], pricing?: EvalPricing) {
  const results: BenchTaskResult[] = [];
  for (const task of tasks) results.push(await runBenchTask(task, pricing));
  const total = (key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
    results.reduce((n, r) => n + r[key], 0);
  const promptTokens = total("inputTokens") + total("cacheReadTokens") + total("cacheWriteTokens");
  return {
    version: BENCH_VERSION,
    fakeProvider: FAKE_PROVIDER,
    pricing: pricing ? { source: pricing.source, version: pricing.version } : null,
    totals: {
      modelCalls: results.reduce((n, r) => n + r.modelCalls, 0),
      /** Every prompt token sent, whichever bucket it was billed in. */
      promptTokens,
      inputTokens: total("inputTokens"),
      outputTokens: total("outputTokens"),
      cacheReadTokens: total("cacheReadTokens"),
      cacheWriteTokens: total("cacheWriteTokens"),
      cacheReadShare: promptTokens ? total("cacheReadTokens") / promptTokens : 0,
      costUsd: sum(results.map((r) => r.costUsd)),
      components: Object.fromEntries(
        COMPONENTS.map((c) => [c, results.reduce((n, r) => n + r.components[c], 0)]),
      ) as Record<Component, number>,
    },
    tasks: results,
  };
}

export type TokenBenchReport = Awaited<ReturnType<typeof runTokenBench>>;
