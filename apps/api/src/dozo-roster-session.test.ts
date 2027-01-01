import { createRouterClient } from "@orpc/server";
import { IsolationError } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouterContext } from "./routes/context.js";
import { spacesRoutes } from "./routes/spaces.js";

function roster(failure?: Error) {
  const actor = {
    userId: "owner",
    spaceId: "home",
    email: "owner@example.test",
    isDeploymentOwner: false,
  };
  const prisma = {
    spaceMember: {
      findUnique: async () => {
        if (failure) throw failure;
        return null;
      },
    },
  };
  const deps = { prisma } as unknown as RouterDeps;
  const routes = spacesRoutes(createRouterContext(deps));
  return (stillAuthorized?: () => Promise<boolean>) =>
    createRouterClient(routes, { context: { actor, stillAuthorized } }).spaces.list({});
}

it("ends a revoked browser session when deletion races the roster read", async () => {
  const read = roster();
  await expect(read(async () => false)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(read(async () => true)).rejects.toBeInstanceOf(IsolationError);
  await expect(read()).rejects.toBeInstanceOf(IsolationError);
});

it("does not treat a failed membership query as a revoked session", async () => {
  const failure = new Error("database offline");
  const recheck = vi.fn(async () => false);
  await expect(roster(failure)(recheck)).rejects.toBe(failure);
  expect(recheck).not.toHaveBeenCalled();
});
