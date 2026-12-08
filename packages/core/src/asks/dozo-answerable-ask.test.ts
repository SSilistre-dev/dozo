import { describe, expect, it } from "vitest";
import { answerableAskMessageIds } from "./answerable-ask.js";

// The brand rules on answerable-ask.ts: a Space's or bot's owner answers others' approval cards.

const snapshot = (viewerAnswersApprovals?: boolean) => ({
  ...(viewerAnswersApprovals ? { viewerAnswersApprovals } : {}),
  activeRuns: [
    { id: "mine", status: "waiting_input", userId: "ada" },
    { id: "graces", status: "waiting_input", userId: "grace" },
    { id: "graces-question", status: "waiting_input", userId: "grace" },
    { id: "graces-tool", status: "running", userId: "grace" },
  ],
  messages: [
    { id: "m1", runId: "mine", blocks: [{ kind: "ask", status: "pending" }] },
    {
      id: "m2",
      runId: "graces",
      blocks: [{ kind: "ask", status: "pending", approvalEffectId: "e1" }],
    },
    { id: "m3", runId: "graces-question", blocks: [{ kind: "ask", status: "pending" }] },
    { id: "m4", runId: "graces-tool", blocks: [{ kind: "tool_question", status: "pending" }] },
    {
      id: "m5",
      runId: "graces",
      blocks: [{ kind: "ask", status: "answered", approvalEffectId: "e0" }],
    },
  ],
});

describe("which cards a Space's or bot's owner answers", () => {
  it("offers the owner another member's approval card, never their question or tool's question", () => {
    expect([...answerableAskMessageIds(snapshot(true), "ada")].sort()).toEqual(["m1", "m2"]);
  });

  it("offers a member only their own run's cards", () => {
    expect([...answerableAskMessageIds(snapshot(), "ada")]).toEqual(["m1"]);
    expect([...answerableAskMessageIds(snapshot(), "grace")].sort()).toEqual(["m2", "m3", "m4"]);
  });
});
