import type { MessageBlock } from "@rakazo/contracts";
import { MessageBlock as MessageBlockSchema } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  dozoAskAnswerText,
  dozoAskChosen,
  dozoAskQuestions,
  dozoAskToggle,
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
    expect(dozoAskQuestions({ ...single, actions: undefined })).toEqual([
      { text: "Which database?", actions: [] },
    ]);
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

  it("leaves a question nobody picked for empty", () => {
    expect(dozoAskAnswerText(several.questions!, [["choice-1"]])).toBe(
      "Which database? → Postgres\nWhich features? → ",
    );
  });

  it("keeps each question on its own line", () => {
    const questions = [{ text: "Which\nday?", actions: choices("Monday", "Friday") }];
    expect(dozoAskAnswerText(questions, [["choice-1"]])).toBe("Which day? → Monday");
  });

  it("marks nothing for a reply the person typed instead", () => {
    expect(dozoAskChosen(several.questions!, "Postgres, and all of them")).toBeUndefined();
    expect(dozoAskChosen(several.questions!, "Which database? → Oracle\nWhich features? → Auth")).toBeUndefined();
    expect(dozoAskChosen(several.questions!, undefined)).toBeUndefined();
    expect(dozoAskChosen(several.questions!, "Which host? → SQLite\nWhich features? → Auth")).toBeUndefined();
  });
});

describe("dozoAskToggle", () => {
  it("keeps one option on a single-choice question and several on one that takes several", () => {
    const picked = [["choice-1"], ["choice-1"]];
    expect(dozoAskToggle(picked, 0, "choice-2", false)).toEqual([["choice-2"], ["choice-1"]]);
    expect(dozoAskToggle(picked, 1, "choice-3", true)).toEqual([["choice-1"], ["choice-1", "choice-3"]]);
    expect(dozoAskToggle(picked, 1, "choice-1", true)).toEqual([["choice-1"], []]);
    expect(picked).toEqual([["choice-1"], ["choice-1"]]);
  });
});
