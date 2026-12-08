import { describe, expect, it } from "vitest";
import { dozoAskUserArguments, dozoAskUserQuestions } from "./dozo-ask-user.js";

const choices = (...labels: string[]) =>
  labels.map((label, index) => ({ id: `choice-${index + 1}`, label }));

describe("dozoAskUserQuestions", () => {
  it("leaves a one-question call to upstream's card", () => {
    expect(dozoAskUserQuestions({ question: "Which?", options: ["A", "B"] }, ["A", "B"])).toBe(
      undefined,
    );
    expect(
      dozoAskUserQuestions({ question: "Which?", multiSelect: false, moreQuestions: [] }, ["A", "B"]),
    ).toBe(undefined);
  });

  it("makes the call's own question the first, then the further ones", () => {
    expect(
      dozoAskUserQuestions(
        {
          question: "Which database? ",
          moreQuestions: [
            { question: "Which features?", options: [" Auth", "Billing"], multiSelect: true },
          ],
        },
        ["Postgres", "SQLite"],
      ),
    ).toEqual([
      { text: "Which database?", actions: choices("Postgres", "SQLite") },
      { text: "Which features?", actions: choices("Auth", "Billing"), multiSelect: true },
    ]);
  });

  it("carries one question that takes several options", () => {
    expect(
      dozoAskUserQuestions({ question: "Which days?", multiSelect: true }, ["Mon", "Tue"]),
    ).toEqual([{ text: "Which days?", actions: choices("Mon", "Tue"), multiSelect: true }]);
  });

  it("refuses a further question the card could not show", () => {
    const ask = (more: unknown[]) => () =>
      dozoAskUserQuestions({ question: "Which?", moreQuestions: more }, ["A", "B"]);
    expect(ask([{ question: "Also?", options: ["A"] }])).toThrow(/two to four/);
    expect(ask([{ question: " ", options: ["A", "B"] }])).toThrow(/two to four/);
    expect(ask([{ question: "Also?", options: ["A", "A"] }])).toThrow(/two to four/);
    expect(ask(["Also?"])).toThrow(/two to four/);
    expect(ask([{ question: "Which?", options: ["C", "D"] }])).toThrow(/differ/);
    const more = ["2", "3", "4", "5"].map((n) => ({ question: `Q${n}?`, options: ["A", "B"] }));
    expect(ask(more)).toThrow(/at most 3/);
  });
});

describe("dozoAskUserArguments", () => {
  it("keeps the further questions as sent, for the schema to check", () => {
    const moreQuestions = [{ question: "Also?", options: "A" }];
    expect(dozoAskUserArguments({ multiSelect: "yes", moreQuestions })).toEqual({
      multiSelect: "yes",
      moreQuestions,
    });
    expect(dozoAskUserArguments({ question: "Which?" })).toEqual({});
  });
});
