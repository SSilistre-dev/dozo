import { beforeEach, expect, it, vi } from "vitest";

const expo = vi.hoisted(() => ({
  projectId: "fake-project" as string | undefined,
  appProjectId: undefined as string | undefined,
}));
vi.mock("expo-constants", () => ({
  default: {
    get easConfig() {
      return expo.projectId ? { projectId: expo.projectId } : undefined;
    },
    get expoConfig() {
      return { extra: { eas: { projectId: expo.appProjectId } } };
    },
  },
}));
vi.mock("expo-notifications", () => ({ getExpoPushTokenAsync: vi.fn() }));

import * as Notifications from "expo-notifications";
import { dozoPushToken } from "./dozo-push-token";

const mint = vi.mocked(Notifications.getExpoPushTokenAsync);

beforeEach(() => {
  expo.projectId = "fake-project";
  expo.appProjectId = undefined;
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

it("falls back to the app config's project, and reads an empty token as none", async () => {
  expo.projectId = undefined;
  expo.appProjectId = "app-project";
  mint.mockResolvedValue({ type: "expo", data: "" });
  expect(await dozoPushToken()).toBeNull();
  expect(mint).toHaveBeenCalledWith({ projectId: "app-project" });
});
