import { ClientError } from "@rakazo/core";
import { assertEditableBotInSpace, IsolationError } from "@rakazo/db";

/**
 * Whether the caller may edit the bot, by the check its changes make: what a read tells the apps,
 * so they offer no change the server would refuse.
 */
export async function dozoMayEditBot(
  ...args: Parameters<typeof assertEditableBotInSpace>
): Promise<boolean> {
  try {
    await assertEditableBotInSpace(...args);
    return true;
  } catch (error) {
    if (error instanceof ClientError || error instanceof IsolationError) return false;
    throw error;
  }
}
