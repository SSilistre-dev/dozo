import { ModelAccountError, TransientModelError } from "@rakazo/adapter-kit";
import { accountWaitUntil } from "@rakazo/core";
import { queueRunForAccount } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { accountOutsOf, callEndOf } from "./dozo-account-outs.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import type { RunHold } from "./runs/lifecycle/run-attempt.js";
import { wakeRun } from "./runs/wakeups/wake-run.js";

/**
 * A run that would fail because every account it may use ran out of its usage waits for the first
 * to open again and then goes on where it stopped, in the same chat with the same message, instead
 * of failing (packages/core/src/dozo-model-pool.ts, `accountWaitUntil`). Its run is queued with
 * that wake time, which starts it again in whichever process claims it first. A new message to the
 * bot or a changed model starts it at once. A run that ends on anything but a usage limit (a
 * refused key, an outage) fails as before, so its error shows. A routine's run backs off as it
 * always has; a helper's run, and one another bot asked for, fail so their caller goes on.
 */

/** Runs that fail as before: a routine's backs off its schedule; the others' callers go on. */
const FAILS_AS_BEFORE = new Set(["routine", "helper", "helper_result", "bot_message"]);

type WaitHold = Pick<RunHold, "deps" | "run" | "runId" | "workerId" | "fence">;
type WaitContext = Pick<RunContext, "computer" | "state">;

/** Whether the run waits for an account instead of failing with `error`; when so, it is queued. */
export async function waitForAccount(
  hold: WaitHold,
  ctx: WaitContext,
  error: unknown,
  now = new Date(),
): Promise<boolean> {
  const { deps, run, runId, workerId, fence } = hold;
  if (!(error instanceof ModelAccountError || error instanceof TransientModelError)) return false;
  if (FAILS_AS_BEFORE.has(run.trigger)) return false;
  // The call the turn ended on, not merely the last one that moved on to a backup.
  const ended = callEndOf(hold);
  if (ended?.reason !== "exhausted") return false;
  const spent = accountOutsOf(hold).filter((out) => out.reason === "exhausted");
  if (!spent.length) spent.push(ended);
  try {
    ctx.computer.lazy.throwIfFailed();
  } catch {
    return false;
  }
  if (!ctx.state.terminalCheckpointComplete)
    await bestEffort("account wait checkpoint", ctx.computer.checkpoint.flush());
  const queued = await bestEffort(
    "account wait",
    queueRunForAccount(
      deps.prisma,
      {
        id: runId,
        spaceId: run.spaceId,
        userId: run.userId,
        threadId: run.threadId,
        botId: run.botId,
      },
      { workerId, fence },
      now,
      (since) => {
        const planned = accountWaitUntil({
          now: now.getTime(),
          since: since.getTime(),
          resets: spent.map((out) => out.resetsAt),
        });
        return planned && { wakeAt: new Date(planned.wakeAt), known: planned.known };
      },
    ),
  );
  if (!queued) return false;
  getLogger().info("run.account_wait", {
    "run.id": runId,
    "run.wait_ms": queued.wakeAt.getTime() - now.getTime(),
  });
  await wakeRun(deps.jobs, runId, { at: queued.wakeAt });
  await bestEffort("account wait signal", deps.events.publishSpaceChange?.(run.spaceId, "runs"));
  return true;
}
