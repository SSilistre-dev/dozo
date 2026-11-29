import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import { callEndOf, holdRequest, noteCallEnd } from "./dozo-account-outs.js";

describe("callEndOf", () => {
  it("is the last call's end, with the reset of a limit, and nothing for a turn without one", () => {
    const hold = {};
    expect(callEndOf(hold)).toBeUndefined();
    const request = {} as AgentRunRequest;
    holdRequest(hold, request);
    expect(callEndOf(hold)).toBeUndefined();
    noteCallEnd(request, "exhausted", 1_000);
    expect(callEndOf(hold)).toEqual({ reason: "exhausted", resetsAt: 1_000 });
    noteCallEnd(request, "answered", 2_000);
    expect(callEndOf(hold)).toEqual({ reason: "answered" });
  });
});
