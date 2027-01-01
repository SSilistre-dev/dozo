import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { createRepos } from "@rakazo/db";
import { isUniqueViolation } from "@rakazo/db";

type CreateBot = ReturnType<typeof createRepos>["createBot"];

/**
 * A bot's id is the client's choice. `createBot` answers a retry with the bot it already made; any
 * other taken id reaches here as a unique violation, and the answer says only that it is taken.
 */
export async function dozoCreateBot(
  repos: { createBot: CreateBot },
  actor: Actor,
  input: Parameters<CreateBot>[1],
) {
  try {
    return await repos.createBot(actor, input);
  } catch (error) {
    if (input.id !== undefined && isUniqueViolation(error)) {
      throw new ClientError("CONFLICT", "This id is already taken.");
    }
    throw error;
  }
}
