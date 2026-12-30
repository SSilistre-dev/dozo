import type { TeachKeyOrder } from "@rakazo/adapters";
import { scheduleComputerSleep, sendTeachKeys, teachKeysContext } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  expireStaleComputerControl,
  getComputerBot,
  holdsControlWithRight,
} from "./computers/computer-control.js";
import type { TaughtSkills } from "./dozo-teach-types.js";
import type { RouterDeps } from "./router.js";

/**
 * Keys typed in a row on a bot's computer, as `computer.input` takes one: only the person
 * holding the screen types on it; while they teach, the recording gets each key; otherwise the
 * keys just reach the computer, in order. On a private bot that is the person's own computer.
 */
export async function typeTeachKeys(
  ctx: {
    deps: RouterDeps;
    taughtSkills: Pick<TaughtSkills, "recordKeys">;
  },
  actor: Actor,
  botId: string,
  keys: string[],
  order?: TeachKeyOrder,
): Promise<{ ok: true }> {
  const bot = await getComputerBot(ctx.deps, actor, botId);
  const computer = bot.computer;
  if (!computer || !(await holdsControlWithRight(ctx.deps, actor, bot))) {
    await expireStaleComputerControl(ctx.deps, computer);
    throw new ClientError("FORBIDDEN", "You are not controlling this computer");
  }
  if (!computer.providerRef) return { ok: true };
  const outcome = await ctx.taughtSkills.recordKeys(actor, bot.id, keys, order);
  if (outcome === "stale") return { ok: true };
  if (outcome === "idle") {
    await sendTeachKeys(ctx.deps, computer, keys, teachKeysContext(actor, bot.id));
  }
  await ctx.deps.prisma.computer.updateMany({
    where: { id: computer.id, state: "running" },
    data: { updatedAt: new Date() },
  });
  scheduleComputerSleep(ctx.deps.jobs, computer.id);
  return { ok: true };
}
