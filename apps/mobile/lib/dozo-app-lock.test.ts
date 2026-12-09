import { describe, expect, it, vi } from "vitest";
import { lockOnReturn, readAppLockSetting } from "./dozo-app-lock";

vi.mock("react-native", () => ({ AppState: { currentState: "active" } }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
}));

const minute = 60_000;

describe("app lock timing", () => {
  it("locks once the app was away at least the chosen minutes", () => {
    expect(lockOnReturn(5, 0, 5 * minute - 1)).toBe(false);
    expect(lockOnReturn(5, 0, 5 * minute)).toBe(true);
    expect(lockOnReturn(0, 1000, 1000)).toBe(true);
  });

  it("never locks when off or when the app never left", () => {
    expect(lockOnReturn(null, 0, 60 * minute)).toBe(false);
    expect(lockOnReturn(1, null, 60 * minute)).toBe(false);
  });

  it("locks when the clock went back while away", () => {
    expect(lockOnReturn(15, 10 * minute, 9 * minute)).toBe(true);
  });

  it("reads only the offered choices; anything else is off", () => {
    expect(readAppLockSetting("0")).toBe(0);
    expect(readAppLockSetting("15")).toBe(15);
    for (const stored of [null, undefined, "", "off", "2", "1.0x"])
      expect(readAppLockSetting(stored)).toBe(null);
  });
});
