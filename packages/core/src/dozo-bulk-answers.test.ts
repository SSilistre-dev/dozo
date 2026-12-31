import type { ActionApprovalRule, DozoCommandRule } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { DozoBulkAnswer } from "./dozo-bulk-answers.js";
import {
  dozoAnswerCards,
  dozoApprovalRuleChoices,
  dozoApprovalRuleOffers,
  dozoApprovalRuleRows,
  dozoBulkApprovalCards,
  dozoChangeApprovalRules,
  dozoChangeCommands,
  dozoCommandChoices,
  dozoCommandRows,
  dozoCommonAnswers,
  dozoEach,
  dozoEachCounts,
  dozoStillSelected,
} from "./dozo-bulk-answers.js";
import { dozoOfferedAnswers } from "./dozo-offered-answers.js";

const actions = (...ids: string[]) =>
  ids.map((id) => ({ id, label: id === "allow" ? "Allow once" : id }));

const approval = (id: string, runId: string, ids = ["allow", "always", "deny"], extra = {}) => ({
  id,
  runId,
  blocks: [
    { kind: "text" },
    {
      kind: "ask",
      text: "Send this?",
      approvalEffectId: `effect-${id}`,
      actions: actions(...ids),
      status: "pending",
      ...extra,
    },
  ],
});

describe("dozoBulkApprovalCards", () => {
  it("lists only pending plain approvals the viewer may answer, with the answers each offers", () => {
    const messages = [
      approval("m1", "r1"),
      approval("m2", "r2", ["allow", "deny"]),
      approval("m3", "r3", ["allow", "always", "deny"], { status: "answered" }),
      approval("m4", "r4", ["allow", "deny"], { outgoingDraft: { body: "hi" } }),
      approval("m5", "r5", ["allow", "deny"], { instructionUpdate: {} }),
      approval("m6", "r6"),
      approval("m9", "r9", ["allow", "deny"], { settingsUpdate: {} }),
      approval("m10", "r10", ["allow", "always", "deny"], { routineUpdate: {} }),
      approval("m11", "r11", ["allow", "always", "deny"], { emailRecipients: ["a@example.test"] }),
      { id: "m7", runId: "r7", blocks: [{ kind: "ask", actions: actions("yes", "no") }] },
      { ...approval("m8", "r8"), runId: null },
    ];
    const cards = dozoBulkApprovalCards(
      messages,
      new Set(["m1", "m2", "m3", "m4", "m5", "m7", "m8", "m9", "m10", "m11"]),
    );
    expect(cards.map((card) => [card.id, card.answers])).toEqual([
      ["m1", ["allow", "always", "deny"]],
      ["m2", ["allow", "deny"]],
    ]);
  });

  it("offers on another member's card only the answers the server takes from the viewer", () => {
    const messages = dozoOfferedAnswers(
      {
        messages: [approval("own", "r1"), approval("member", "r2")],
        activeRuns: [
          { id: "r1", userId: "owner" },
          { id: "r2", userId: "member" },
        ],
        othersCardAnswers: ["allow", "deny"],
      },
      "owner",
    )!;
    expect(dozoBulkApprovalCards(messages).map((card) => card.answers)).toEqual([
      ["allow", "always", "deny"],
      ["allow", "deny"],
    ]);
  });

  it("does not take an allow that covers the whole Space for Allow once", () => {
    const [card] = dozoBulkApprovalCards([
      {
        id: "m1",
        runId: "r1",
        blocks: [
          {
            kind: "ask",
            approvalEffectId: "e1",
            actions: [
              { id: "allow", label: "Allow in this space" },
              { id: "deny", label: "Deny" },
            ],
          },
        ],
      },
    ]);
    expect(card?.answers).toEqual(["deny"]);
  });
});

describe("dozoCommonAnswers", () => {
  const cards = [
    { id: "own", answers: ["allow", "always", "deny"] as const },
    { id: "member", answers: ["allow", "deny"] as const },
    { id: "space-wide", answers: ["deny"] as const },
  ].map((card) => ({ ...card, answers: [...card.answers] }));
  it("offers only the answers every chosen card takes", () => {
    expect(dozoCommonAnswers(cards, ["own"])).toEqual(["allow", "always", "deny"]);
    expect(dozoCommonAnswers(cards, ["own", "member"])).toEqual(["allow", "deny"]);
    expect(dozoCommonAnswers(cards, ["own", "member", "space-wide"])).toEqual(["deny"]);
    expect(dozoCommonAnswers(cards, [])).toEqual([]);
  });
});

describe("dozoEach", () => {
  it("answers each card on its own: skips a card without the answer, closes one answered first", async () => {
    const cards = dozoBulkApprovalCards([
      approval("a", "r1"),
      approval("b", "r2", ["allow", "deny"]),
      approval("c", "r3"),
    ]);
    const sent: string[] = [];
    const results = await dozoEach(
      cards,
      (card) => card.answers.includes("always"),
      async (card) => {
        sent.push(card.id);
        if (card.id === "c") throw Object.assign(new Error("answered"), { code: "CONFLICT" });
      },
    );
    expect(sent).toEqual(["a", "c"]);
    expect(results).toEqual(["done", "skipped", "closed"]);
    expect(dozoEachCounts(results)).toEqual({
      done: 1,
      skipped: 1,
      closed: 1,
      refused: 0,
      failed: 0,
    });
  });

  it("counts an answer the server refused apart from a card no longer waiting", async () => {
    const results = await dozoEach(
      ["answered", "refused", "closed"],
      () => true,
      async (item) => {
        if (item === "refused") throw Object.assign(new Error("refused"), { code: "FORBIDDEN" });
        if (item === "closed") throw Object.assign(new Error("closed"), { code: "CONFLICT" });
      },
    );
    expect(results).toEqual(["done", "refused", "closed"]);
  });

  it("keeps going after a failure and reports it with its item", async () => {
    const results = await dozoEach(
      [1, 2, 3],
      () => true,
      async (item) => {
        if (item === 1) throw new Error("offline");
      },
    );
    expect(results).toEqual(["failed", "done", "done"]);
  });
});

describe("dozoApprovalRuleOffers", () => {
  const rule = (matchKind: "site" | "category", matchValue: string) => ({
    id: "rule",
    effect: "require_approval" as const,
    matchKind,
    matchValue,
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  it("offers each effect the rule's own control offers, and removal always", () => {
    expect(dozoApprovalRuleOffers(rule("site", "example.com"), "always_allow")).toBe(true);
    expect(dozoApprovalRuleOffers(rule("category", "send"), "deny")).toBe(false);
    expect(dozoApprovalRuleOffers(rule("category", "send"), "remove")).toBe(true);
  });
});

describe("dozoAnswerCards", () => {
  it("answers only the chosen cards that offer the answer", async () => {
    const cards: { id: string; message: string; answers: DozoBulkAnswer[] }[] = [
      { id: "a", message: "A", answers: ["allow", "always", "deny"] },
      { id: "b", message: "B", answers: ["deny"] },
      { id: "c", message: "C", answers: ["allow", "always", "deny"] },
    ];
    const answer = vi.fn(async () => {});
    expect(await dozoAnswerCards(cards, ["a", "b"], "always", answer)).toEqual(["done", "skipped"]);
    expect(answer.mock.calls).toEqual([["A", "always"]]);
  });
});

describe("dozoChangeApprovalRules", () => {
  const rules: ActionApprovalRule[] = [
    { id: "ask", effect: "require_approval", matchKind: "site", matchValue: "example.com" },
    { id: "blocked", effect: "deny", matchKind: "site", matchValue: "example.org" },
    { id: "category", effect: "require_approval", matchKind: "category", matchValue: "send" },
    { id: "left", effect: "require_approval", matchKind: "site", matchValue: "example.net" },
  ].map((rule) => ({ ...rule, createdAt: "2026-12-01T00:00:00.000Z" }) as ActionApprovalRule);
  const chosen = ["ask", "blocked", "category"];
  const calls = () => ({ remove: vi.fn(async () => {}), set: vi.fn(async () => {}) });

  it("sets each chosen rule that takes the effect and does not have it yet", async () => {
    const api = calls();
    expect(await dozoChangeApprovalRules(rules, chosen, "deny", api)).toEqual([
      "done",
      "done",
      "skipped",
    ]);
    expect(api.set.mock.calls).toEqual([
      [{ effect: "deny", matchKind: "site", matchValue: "example.com" }],
    ]);
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("removes each chosen rule, whatever its kind, and no other", async () => {
    const api = calls();
    expect(await dozoChangeApprovalRules(rules, chosen, "remove", api)).toEqual([
      "done",
      "done",
      "done",
    ]);
    expect(api.remove.mock.calls).toEqual([["ask"], ["blocked"], ["category"]]);
    expect(api.set).not.toHaveBeenCalled();
  });

  it("offers a choice once a chosen rule takes it, under the caller's label", () => {
    const labels = { always_allow: "Yes", require_approval: "Ask", deny: "No", remove: "Remove" };
    const choices = dozoApprovalRuleChoices(rules, labels);
    expect(choices.map((choice) => [choice.id, choice.label, choice.remove])).toEqual([
      ["always_allow", "Yes", undefined],
      ["require_approval", "Ask", undefined],
      ["deny", "No", undefined],
      ["remove", "Remove", true],
    ]);
    const offered = (ids: string[]) =>
      choices.filter((choice) => choice.offered(ids)).map((choice) => choice.id);
    expect(offered(["category"])).not.toContain("deny");
    expect(offered(["category"])).toContain("remove");
    expect(offered(["category", "ask"])).toContain("deny");
    expect(offered([])).toEqual([]);
    expect(dozoApprovalRuleRows(rules)[0]).toMatchObject({ id: "ask", label: "example.com" });
  });
});

describe("dozoChangeCommands", () => {
  it("updates or removes each chosen command with its own call", async () => {
    const api = { remove: vi.fn(async () => {}), update: vi.fn(async () => {}) };
    expect(await dozoChangeCommands(["a", "b"], "block", api)).toEqual(["done", "done"]);
    expect(api.update.mock.calls).toEqual([
      ["a", "block"],
      ["b", "block"],
    ]);
    expect(api.remove).not.toHaveBeenCalled();
    await dozoChangeCommands(["b"], "remove", api);
    expect(api.remove.mock.calls).toEqual([["b"]]);
    expect(api.update).toHaveBeenCalledTimes(2);
  });

  it("offers Allow unless a command says permanent approvals are off", () => {
    const command = (canAllow?: boolean) =>
      ({ id: "c", botName: "Chef", words: ["git", "status"], canAllow }) as DozoCommandRule;
    const labels = { allow: "Allow", block: "Block", remove: "Remove" };
    const ids = (rules: DozoCommandRule[]) =>
      dozoCommandChoices(rules, labels).map((choice) => choice.id);
    expect(ids([command(), command(true)])).toEqual(["allow", "block", "remove"]);
    expect(ids([command(true), command(false)])).toEqual(["block", "remove"]);
    const [allow, , remove] = dozoCommandChoices([command()], labels);
    expect([allow!.offered([]), allow!.offered(["c"]), remove!.remove]).toEqual([
      false,
      true,
      true,
    ]);
    expect(dozoCommandRows([command()])).toEqual([
      { id: "c", label: "git status", detail: "Chef" },
    ]);
  });
});

describe("dozoStillSelected", () => {
  it("drops a selected id that left the list and keeps the list's order", () => {
    expect(dozoStillSelected(["a", "b", "c"], new Set(["c", "gone", "a"]))).toEqual(["a", "c"]);
  });
});
