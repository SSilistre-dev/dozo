import type { ConnectorTool } from "@rakazo/adapter-kit";

export const SCHEDULE_RUNS_TOOL = "schedule_runs";
export const SCHEDULE_RUNS_DEFAULT = 5;
export const SCHEDULE_RUNS_MAX = 20;

const otherBot = { bot_id: { type: "string" }, bot_name: { type: "string" } };

/** How a routine's recent runs went, for a bot asked why one failed or what it said. */
export const scheduleRunsTool: ConnectorTool = {
  name: SCHEDULE_RUNS_TOOL,
  description:
    "Show how one of this bot's schedules ran lately, or another bot's by bot_id or exact bot_name: newest first, each run's status, times, error and the start of its reply.",
  inputSchema: {
    type: "object",
    properties: {
      routineId: { type: "string" },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: SCHEDULE_RUNS_MAX,
        description: `Runs to show, ${SCHEDULE_RUNS_DEFAULT} by default.`,
      },
      ...otherBot,
    },
    required: ["routineId"],
  },
};

export const routineRunTools: ConnectorTool[] = [scheduleRunsTool];
