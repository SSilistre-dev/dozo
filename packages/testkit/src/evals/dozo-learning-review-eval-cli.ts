import type { AgentRunModel, AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import { ModelConnectInputSchema } from "@rakazo/contracts";
import type { LearningReviewSubject } from "./dozo-learning-review-eval-run.js";
import {
  learningEvalCosts,
  message,
  runLearningReviewEval,
} from "./dozo-learning-review-eval-run.js";
import type { EvalJudge } from "./judge.js";
import { createEvalJudge } from "./judge.js";
import type { EvalPricing, MeasuredCall } from "./measurement.js";
import { validatePricing } from "./measurement.js";
import { redact } from "./report.js";

// The command line of the learning review evaluation (dozo-learning-review-eval.ts).

export type LearningEvalCliIo = {
  /** A file's text, or undefined when it cannot be read. */
  read: (path: string) => string | undefined;
  write: (path: string, text: string) => void;
  log: (line: string) => void;
  /** The provider-neutral runtime both the review model and the judge are called through. */
  runtime: () => AgentRuntime;
};

const DEFAULT_OUTPUT = "test-report/evals/dozo-learning-review.json";

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

/** A connection file read as the model it names; undefined when it is not one. */
function connection(io: LearningEvalCliIo, path: string | undefined): AgentRunModel | undefined {
  const text = path ? io.read(path) : undefined;
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = ModelConnectInputSchema.safeParse(value);
  if (!parsed.success || !parsed.data.modelId?.trim()) return undefined;
  const { modelId, maxImagesPerPrompt, maxTokens } = parsed.data;
  return {
    ...parsed.data,
    id: modelId,
    allowPrivateEndpoint: true,
    maxImagesPerPrompt: maxImagesPerPrompt ?? undefined,
    maxTokens: maxTokens ?? 2048,
  } as AgentRunModel;
}

function pricing(io: LearningEvalCliIo, path: string | undefined): EvalPricing | undefined | null {
  if (!path) return undefined;
  const text = io.read(path);
  try {
    return validatePricing(JSON.parse(text ?? ""));
  } catch {
    return null;
  }
}

/** Collects a call's usage once by its id, as the evaluation reports read it. */
function collector() {
  const calls = new Map<string, MeasuredCall>();
  const onUsage: NonNullable<AgentRunRequest["onUsage"]> = (usage) => {
    if (usage.callId) calls.set(usage.callId, { id: usage.callId, ...usage });
  };
  return { calls, onUsage };
}

/**
 * The command line: `--live --connection <review model.json> [--pricing <file>]
 * [--judge-connection <judge model.json> --judge-pricing <file>] [--output <file>]`. Nothing is
 * asked without `--live`. Exit 0 when nothing failed (and, with a judge, every example passed),
 * 2 otherwise, 64 for a missing or unreadable file. Connection secrets never reach the output.
 */
export async function runLearningEvalCli(
  args: readonly string[],
  io: LearningEvalCliIo,
): Promise<number> {
  if (!args.includes("--live")) {
    io.log("learning review eval: not run, pass --live to ask a model; nothing was asked.");
    return 0;
  }
  const model = connection(io, option(args, "--connection"));
  if (!model) {
    io.log("learning review eval: a valid --connection file is required; nothing was asked.");
    return 64;
  }
  const subjectPricing = pricing(io, option(args, "--pricing"));
  const judgePath = option(args, "--judge-connection");
  const judgeModel = judgePath ? connection(io, judgePath) : undefined;
  const judgePricing = pricing(io, option(args, "--judge-pricing"));
  if (subjectPricing === null || (judgePath && (!judgeModel || !judgePricing))) {
    io.log(
      "learning review eval: a judge needs a valid --judge-connection and --judge-pricing, and every pricing file explicit rates; nothing was asked.",
    );
    return 64;
  }
  const secrets = [model, judgeModel].flatMap((item) => [
    String((item as { apiKey?: unknown } | undefined)?.apiKey ?? ""),
    String((item as { baseUrl?: unknown } | undefined)?.baseUrl ?? ""),
  ]);
  const runtime = io.runtime();
  const subjectUsage = collector();
  const judgeUsage = collector();
  let asked = 0;
  const subject: LearningReviewSubject = async (request, signal) => {
    asked += 1;
    const id = `dozo-learning-eval-${asked}`;
    let text = "";
    for await (const event of runtime.run(
      {
        botId: id,
        threadId: id,
        runId: id,
        usageOperationKind: "setup",
        onUsage: subjectUsage.onUsage,
        prompt: request.prompt,
        instructions: request.instructions,
        history: [],
        tools: [],
        model: { ...model, thinkingLevel: "off" },
        allowSilentEmpty: true,
      },
      { operationId: id, traceId: id, spaceId: id, userId: id, signal },
    )) {
      if (event.type === "done" && event.text) text = event.text;
    }
    return text;
  };
  const rawJudge = judgeModel && createEvalJudge(runtime, judgeModel, judgeUsage.onUsage);
  const judge: EvalJudge | undefined = rawJudge
    ? async (input, signal) => {
        try {
          const verdict = await rawJudge(input, signal);
          return { ...verdict, reason: redact(verdict.reason, secrets) };
        } catch (error) {
          throw new Error(redact(message(error), secrets));
        }
      }
    : undefined;
  const result = await runLearningReviewEval({ subject, judge });
  const costs = learningEvalCosts({
    subject: { calls: [...subjectUsage.calls.values()], pricing: subjectPricing },
    judge: judge
      ? { calls: [...judgeUsage.calls.values()], pricing: judgePricing ?? undefined }
      : undefined,
  });
  const output = option(args, "--output") ?? DEFAULT_OUTPUT;
  io.write(output, `${JSON.stringify({ ...result, costs }, null, 2)}\n`);
  const usd = (value: number | null) => (value === null ? "unknown" : `$${value.toFixed(4)}`);
  const { pass, fail, unqualified } = result.summary;
  io.log(
    `learning review eval ${result.version}: ${pass} pass, ${fail} fail, ${unqualified} unqualified${
      judge ? "" : " (no judge: only the contract was checked)"
    }; review ${usd(costs.subject.costUsd)}${costs.judge ? `, judge ${usd(costs.judge.costUsd)}` : ""}; ${output}`,
  );
  return fail > 0 || (judge && (unqualified > 0 || !result.qualified)) ? 2 : 0;
}
