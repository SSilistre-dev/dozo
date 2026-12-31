import { describe, expect, it } from "vitest";
import { isOwnerStartedRun, planActionGate } from "./runs/action-approval.js";

// The adapter checks whether a connector is already trusted in dozo-outside-gate.test.ts.
// A routine reading a calendar for the first time can be reviewed without waiting for a person.

describe("a routine run reading the calendar", () => {
  const unruled = {
    decision: "allow" as const,
    source: "default" as const,
    matchingRules: [],
    decisiveRules: [],
  };
  const read = (mode: "never" | "auto" | "ask", checkerConfigured = true) =>
    planActionGate({
      resolved: unruled,
      mode,
      consequential: false,
      reviewOnly: true,
      checkerConfigured,
    });

  it("treats an ordinary scheduled run as the owner's", () => {
    expect(isOwnerStartedRun("routine", false)).toBe(true);
  });

  it("runs the read in Ask and Never ask, and only has the approval model judge it in Auto", () => {
    expect(read("ask")).toBe("allow");
    expect(read("never")).toBe("allow");
    expect(read("auto")).toBe("judge");
    expect(read("auto", false)).toBe("allow");
  });

  it("never needs a person for the read unless a rule says to ask", () => {
    const ask = planActionGate({
      resolved: { ...unruled, decision: "ask", source: "require_approval" },
      mode: "ask",
      consequential: false,
      reviewOnly: true,
      checkerConfigured: true,
    });
    expect(ask).toBe("ask");
  });
});
