import { beforeEach, expect, it, vi } from "vitest";

const expo = vi.hoisted(() => ({ projectId: "fake-project" as string | undefined }));
vi.mock("expo-constants", () => ({
  default: {
    get easConfig() {
      return { projectId: expo.projectId };
    },
  },
}));
vi.mock("expo-notifications", () => ({ getExpoPushTokenAsync: vi.fn() }));

import * as Notifications from "expo-notifications";
import { dozoPushToken } from "./dozo-push-token";

const mint = vi.mocked(Notifications.getExpoPushTokenAsync);

beforeEach(() => {
  expo.projectId = "fake-project";
  mint.mockReset().mockResolvedValue({ type: "expo", data: "ExponentPushToken[phone]" });
});

it("names this phone by its Expo push token, and by nothing where none can be minted", async () => {
  expect(await dozoPushToken()).toBe("ExponentPushToken[phone]");
  expect(mint).toHaveBeenCalledWith({ projectId: "fake-project" });
  mint.mockRejectedValue(new Error("no push here"));
  expect(await dozoPushToken()).toBeNull();
  expo.projectId = undefined;
  expect(await dozoPushToken()).toBeNull();
});
