import type { TeachKeyOrder } from "@rakazo/adapters";
import { scheduleComputerSleep, sendTeachKeys, teachKeysContext } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { expireStaleComputerControl, holdsComputerControl } from "./computers/computer-control.js";
import type { TaughtSkills } from "./dozo-teach-types.js";
import type { RouterDeps } from "./router.js";
import type { RouterContext } from "./routes/context.js";

/**
 * Keys typed in a row on a bot's computer, as `computer.input` takes one: only the person
 * holding the screen types on it; while they teach, the recording gets each key; otherwise the
 * keys just reach the computer, in order.
 */
export async function typeTeachKeys(
  ctx: {
    deps: RouterDeps;
    getBot: RouterContext["repos"]["getBot"];
    taughtSkills: Pick<TaughtSkills, "recordKeys">;
  },
  actor: Actor,
  botId: string,
  keys: string[],
  order?: TeachKeyOrder,
): Promise<{ ok: true }> {
  const bot = await ctx.getBot(actor, botId);
  const computer = bot.computer;
  if (!computer || !holdsComputerControl(computer, bot.id, actor)) {
    await expireStaleComputerControl(ctx.deps, computer);
    throw new ClientError("FORBIDDEN", "You are not controlling this computer");
  }
  if (!computer.providerRef) return { ok: true };
  const outcome = await ctx.taughtSkills.recordKeys(actor, bot.id, keys, order);
  if (outcome === "stale") return { ok: true };
  if (outcome === "idle") {
    await sendTeachKeys(ctx.deps.sandbox, computer, keys, teachKeysContext(actor, bot.id));
  }
  await ctx.deps.prisma.computer.updateMany({
    where: { id: computer.id, state: "running" },
    data: { updatedAt: new Date() },
  });
  scheduleComputerSleep(ctx.deps.jobs, computer.id);
  return { ok: true };
}
