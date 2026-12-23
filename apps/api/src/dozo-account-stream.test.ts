import { expect, it, vi } from "vitest";
import { dozoAccountFrames, dozoRuleSaved } from "./dozo-account-stream.js";
import type { RouterDeps } from "./router.js";

const actor = { spaceId: "space-1", userId: "user-1" };

async function* once<T>(value: T) {
  yield value;
}

function frames(allowed: boolean) {
  const deps = {
    prisma: { $queryRaw: async () => [{ allowed }] },
    dozoAdmin: { realtime: { subscribe: async () => async () => undefined } },
  } as unknown as RouterDeps;
  return dozoAccountFrames(deps, { actor, sessionId: "session-1" }, () => once("roster" as const));
}

it("carries the site settings' signal beside upstream's frames", async () => {
  const stream = frames(true);
  const seen = [(await stream.next()).value, (await stream.next()).value];
  await stream.return(undefined);
  expect(seen.sort()).toEqual(["roster", "site"]);
});

it("ends for a caller who may no longer read the Space", async () => {
  await expect(frames(false).next()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});

it("looks for waiting cards only after an always-allow rule, once the other apps are told", async () => {
  const changed = vi.fn();
  const findMany = vi.fn(async () => []);
  const deps = { prisma: { run: { findMany } } } as unknown as Parameters<typeof dozoRuleSaved>[0];
  await dozoRuleSaved(deps, actor, { effect: "ask" }, changed);
  expect(changed).toHaveBeenCalledWith("user-1");
  expect(findMany).not.toHaveBeenCalled();
  await dozoRuleSaved(deps, actor, { effect: "always_allow" }, changed);
  expect(findMany).toHaveBeenCalledOnce();
  expect(changed.mock.invocationCallOrder[1]!).toBeLessThan(findMany.mock.invocationCallOrder[0]!);
});
