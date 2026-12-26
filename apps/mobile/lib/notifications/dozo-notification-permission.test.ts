import { beforeEach, expect, it, vi } from "vitest";

// Runs on the branded tree, where push.ts and live-notifications.ts ask through this helper.

const system = vi.hoisted(() => ({
  status: "undetermined" as "undetermined" | "denied" | "granted",
  answer: "denied" as "denied" | "granted",
  prompts: 0,
}));
const read = () => ({ status: system.status, granted: system.status === "granted" });

vi.mock("expo-notifications", () => ({
  getPermissionsAsync: vi.fn(async () => read()),
  // Android shows its prompt again to an app that asks after Don't allow.
  requestPermissionsAsync: vi.fn(async () => {
    if (system.status !== "granted") {
      system.prompts += 1;
      system.status = system.answer;
    }
    return read();
  }),
}));

import { dozoNotificationsAllowedAndroid } from "./dozo-notification-permission";

beforeEach(() => {
  system.status = "undetermined";
  system.prompts = 0;
});

it("asks once; after Don't allow, later visits do not ask again", async () => {
  system.answer = "denied";
  await expect(dozoNotificationsAllowedAndroid()).resolves.toBe(false);
  await expect(dozoNotificationsAllowedAndroid()).resolves.toBe(false);
  await expect(dozoNotificationsAllowedAndroid()).resolves.toBe(false);
  expect(system.prompts).toBe(1);
});

it("allows at once after Allow, and asks nothing when already allowed", async () => {
  system.answer = "granted";
  await expect(dozoNotificationsAllowedAndroid()).resolves.toBe(true);
  await expect(dozoNotificationsAllowedAndroid()).resolves.toBe(true);
  expect(system.prompts).toBe(1);
});
