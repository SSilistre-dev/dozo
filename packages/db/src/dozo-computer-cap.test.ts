import { describe, expect, it } from "vitest";
import { resolveMaxComputersPerUser } from "./dozo-computer-cap.js";

describe("resolveMaxComputersPerUser", () => {
  it("reads no cap from an unset, blank or zero value", () => {
    expect(resolveMaxComputersPerUser(undefined)).toBe(0);
    expect(resolveMaxComputersPerUser(" ")).toBe(0);
    expect(resolveMaxComputersPerUser("0")).toBe(0);
  });

  it("reads a positive integer and refuses anything else", () => {
    expect(resolveMaxComputersPerUser("3")).toBe(3);
    expect(() => resolveMaxComputersPerUser("-1")).toThrow(/positive integer/);
    expect(() => resolveMaxComputersPerUser("2.5")).toThrow(/positive integer/);
  });
});
