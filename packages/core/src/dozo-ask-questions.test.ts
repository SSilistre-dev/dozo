import type { MessageBlock } from "@rakazo/contracts";
import { MessageBlock as MessageBlockSchema } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  dozoAskAnswerText,
  dozoAskChosen,
  dozoAskQuestions,
  dozoIsQuestionsCard,
} from "./dozo-ask-questions.js";

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;

const choices = (...labels: string[]) =>
  labels.map((label, index) => ({ id: `choice-${index + 1}`, label }));

const single: AskBlock = {
  kind: "ask",
  text: "Which database?",
  status: "pending",
  actions: choices("Postgres", "SQLite"),
};

const several: AskBlock = {
  ...single,
  questions: [
    { text: "Which database?", actions: choices("Postgres", "SQLite") },
    { text: "Which features?", actions: choices("Auth", "Billing, invoices", "Search"), multiSelect: true },
  ],
};

describe("dozoAskQuestions", () => {
  it("reads a card stored before several questions as its one question", () => {
    expect(dozoAskQuestions(single)).toEqual([
      { text: "Which database?", actions: choices("Postgres", "SQLite") },
    ]);
    expect(dozoIsQuestionsCard(single)).toBe(false);
  });

  it("reads every question of a card that has them", () => {
    expect(dozoAskQuestions(several)).toBe(several.questions);
    expect(dozoIsQuestionsCard(several)).toBe(true);
    expect(dozoIsQuestionsCard({ ...single, questions: [{ ...several.questions![1]! }] })).toBe(true);
    expect(dozoIsQuestionsCard({ ...single, questions: [several.questions![0]!] })).toBe(false);
  });

  it("leaves the first question as text and actions, which a release that predates it reads alone", () => {
    const parsed = MessageBlockSchema.parse(several);
    expect(parsed).toMatchObject({ text: "Which database?", actions: choices("Postgres", "SQLite") });
    expect(parsed.kind === "ask" && parsed.questions).toEqual(several.questions);
  });
});

describe("dozoAskAnswerText", () => {
  it("gives the bot one line per question with the options chosen, in the card's order", () => {
    const answer = dozoAskAnswerText(several.questions!, [["choice-2"], ["choice-3", "choice-2"]]);
    expect(answer).toBe("Which database? → SQLite\nWhich features? → Billing, invoices, Search");
    expect(dozoAskChosen(several.questions!, answer)).toEqual([
      ["choice-2"],
      ["choice-2", "choice-3"],
    ]);
  });

  it("keeps each question on its own line", () => {
    const questions = [{ text: "Which\nday?", actions: choices("Monday", "Friday") }];
    expect(dozoAskAnswerText(questions, [["choice-1"]])).toBe("Which day? → Monday");
  });

  it("marks nothing for a reply the person typed instead", () => {
    expect(dozoAskChosen(several.questions!, "Postgres, and all of them")).toBeUndefined();
    expect(dozoAskChosen(several.questions!, "Which database? → Oracle\nWhich features? → Auth")).toBeUndefined();
    expect(dozoAskChosen(several.questions!, undefined)).toBeUndefined();
  });
});
