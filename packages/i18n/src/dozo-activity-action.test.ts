import { expect, it } from "vitest";
import { dozoActivityAction } from "./dozo-activity-action.js";

it("groups related actions by their full namespace and keeps distinct actions separate", () => {
  const passkey = dozoActivityAction("auth.passkey.added");
  const device = dozoActivityAction("device.paired");
  const space = dozoActivityAction("space.renamed");
  const ids = [passkey?.id, device?.id, space?.id];
  expect(ids).not.toContain(undefined);
  expect(new Set(ids).size).toBe(ids.length);
  expect(passkey).toEqual(dozoActivityAction("auth.passkey.removed"));
  expect(device).toEqual(dozoActivityAction("device.revoked"));
  expect(space).toEqual(dozoActivityAction("space.created"));
  expect(dozoActivityAction("auth.sign_in")).not.toEqual(dozoActivityAction("auth.sign_out"));
});

it("falls back to the stable action name for unknown or near-miss keys", () => {
  for (const action of [
    "plan.granted",
    "auth.sign_in.other",
    "auth.passkey",
    "deviceX.paired",
    "other.space.created",
    "constructor",
    "__proto__",
    "toString",
  ])
    expect(dozoActivityAction(action)).toBeNull();
});
