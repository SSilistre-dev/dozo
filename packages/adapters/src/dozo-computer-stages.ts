import type { ComputerRef } from "@rakazo/adapter-kit";

const MAX_STAGES = 24;
const MAX_NAME_LENGTH = 40;

/**
 * The stage durations a supervisor reports for a start, as `{ stagesMs }` for the computer
 * reference. An older supervisor sends none, and a malformed entry is left out: the timings only
 * feed a log line and must never fail a start.
 */
export function supervisorStages(value: unknown): { stagesMs?: Record<string, number> } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const stagesMs: Record<string, number> = {};
  for (const [name, ms] of Object.entries(value).slice(0, MAX_STAGES)) {
    if (
      name.length <= MAX_NAME_LENGTH &&
      typeof ms === "number" &&
      Number.isFinite(ms) &&
      ms >= 0
    ) {
      stagesMs[name] = Math.round(ms);
    }
  }
  return Object.keys(stagesMs).length > 0 ? { stagesMs } : {};
}

/**
 * Times the steps the server takes around a start, one after another: `lap` counts the time since
 * the last `restart` or `lap`, and a step that runs twice (a recovery) adds up.
 */
export function setupStages(now: () => number = () => performance.now()) {
  const totals: Record<string, number> = {};
  let last = now();
  return {
    restart() {
      last = now();
    },
    lap(name: string) {
      const at = now();
      totals[name] = (totals[name] ?? 0) + (at - last);
      last = at;
    },
    /** The log fields: these steps, and the supervisor's under `supervisor.`. */
    fields(ref: Pick<ComputerRef, "stagesMs">): Record<string, number> {
      return {
        ...Object.fromEntries(Object.entries(totals).map(([name, ms]) => [name, Math.round(ms)])),
        ...Object.fromEntries(
          Object.entries(ref.stagesMs ?? {}).map(([name, ms]) => [`supervisor.${name}`, ms]),
        ),
      };
    },
  };
}
