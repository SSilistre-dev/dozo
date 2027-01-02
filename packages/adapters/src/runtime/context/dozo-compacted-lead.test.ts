import { describe, expect, it } from "vitest";
import { isCompactedSummary } from "./dozo-compacted-lead.js";
import { formatCompactedSummary } from "./history-compaction.prompt.js";
import { COMPACTED_LEAD, turnHistorySignals } from "./turn-cache.js";

const EARLIER = "Rakazo-owned compacted context through message sequence 10:\nSummary";
const note = (content: string) => ({ role: "user" as const, content });

describe("the summary of older messages", () => {
  it("is recognised as it is written now and as it was written before", () => {
    const written = formatCompactedSummary("Summary", 10);
    for (const content of [written, EARLIER]) {
      expect(isCompactedSummary(content, COMPACTED_LEAD)).toBe(true);
      expect(turnHistorySignals([note(content)]).hasSummary).toBe(true);
    }
  });

  it("is not any message that only mentions one", () => {
    expect(isCompactedSummary(`See: ${EARLIER}`, COMPACTED_LEAD)).toBe(false);
    expect(turnHistorySignals([note("What is a compacted context?")]).hasSummary).toBe(false);
  });
});
