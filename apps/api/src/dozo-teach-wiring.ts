import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { createTeachClickLabeller } from "./dozo-teach-labels.js";
import { createTeachValueSuggester } from "./dozo-teach-suggest.js";
import type { DozoTeachWiring } from "./dozo-teach-types.js";

/** Spread into the router's dependencies where the server builds them. */
export function dozoTeachWiring(deps: {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  resolveModel: (scope: {
    userId: string;
    spaceId: string;
    botId: string;
  }) => Promise<AgentRunRequest["model"]>;
}): { dozoTeach: DozoTeachWiring } {
  return {
    dozoTeach: { suggest: createTeachValueSuggester(deps), label: createTeachClickLabeller(deps) },
  };
}
