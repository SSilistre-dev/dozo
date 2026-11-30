import { describe, expect, it } from "vitest";
import { keptTeachClicks, teachRecordingOf } from "./dozo-taught-skills-recording.js";

describe("teachRecordingOf", () => {
  it("does not read a failure other than a recording out of its shape as a refusal", () => {
    const unreadable = {
      get events(): never {
        throw new Error("read failed");
      },
      snapshots: [],
    };
    expect(() => teachRecordingOf({ id: "skill-1", recording: unreadable })).toThrow("read failed");
  });
});

describe("keptTeachClicks", () => {
  it("keeps a click without a window as its coordinate alone, and one with a window", () => {
    const recording = {
      events: [],
      snapshots: [],
      dozoTargets: [{ eventIndex: 0 }, { eventIndex: 1, window: "Mail" }],
    };
    expect(keptTeachClicks("skill-1", recording, [], { decisions: {} })).toEqual([
      { eventIndex: 0 },
      { eventIndex: 1, window: "Mail" },
    ]);
  });
});
