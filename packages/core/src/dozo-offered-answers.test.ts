import { describe, expect, it } from "vitest";
import { dozoBulkApprovalCards } from "./dozo-bulk-answers.js";
import { dozoOfferedAnswers } from "./dozo-offered-answers.js";
import { isApprovalAskBlock } from "./runs/action-approval.js";

const approval = {
  kind: "ask",
  status: "pending",
  actions: [{ id: "allow" }, { id: "always" }, { id: "allow_run" }, { id: "deny" }],
};

/** Grace's run waits on an approval card; Ada's own run waits on another. */
const snapshot = (othersCardAnswers?: string[]) => ({
  ...(othersCardAnswers ? { othersCardAnswers } : {}),
  run: null,
  activeRuns: [
    { id: "graces", userId: "grace" },
    { id: "adas", userId: "ada" },
  ],
  messages: [
    { id: "m1", runId: "graces", blocks: [approval] },
    { id: "m2", runId: "adas", blocks: [approval] },
    { id: "m3", runId: "graces", blocks: [{ ...approval, status: "answered" }] },
  ],
});

const offered = (snap: ReturnType<typeof snapshot>, viewer: string) =>
  dozoOfferedAnswers(snap, viewer)?.map((message) =>
    message.blocks.map((block) => block.actions?.map((action) => action.id)),
  );

describe("the answers a card offers its viewer", () => {
  it("offers on another member's open card only the answers the server takes from the viewer", () => {
    expect(offered(snapshot(["allow", "deny"]), "ada")).toEqual([
      [["allow", "deny"]],
      [["allow", "always", "allow_run", "deny"]],
      [["allow", "always", "allow_run", "deny"]],
    ]);
  });

  it("reads the run from a snapshot without its active runs, and leaves other blocks alone", () => {
    const messages = [
      { id: "m1", runId: "graces", blocks: [{ kind: "text" }, { kind: "ask", status: "pending" }] },
      { id: "m2", runId: null, blocks: [approval] },
    ];
    const snap = { othersCardAnswers: ["deny"], run: { id: "graces", userId: "grace" }, messages };
    expect(dozoOfferedAnswers(snap, "ada")).toEqual(messages);
    expect(dozoOfferedAnswers({ ...snap, run: null }, "ada")).toEqual(messages);
  });

  it("marks another member's open card as answered only by those, so the cards offer no edit", () => {
    const marked = (viewer: string) =>
      dozoOfferedAnswers(snapshot(["allow", "deny"]), viewer)?.map((message) =>
        message.blocks.map((block) => "answersOnly" in block),
      );
    expect(marked("ada")).toEqual([[true], [false], [false]]);
  });

  it("leaves every card whole when the server sends no such answers", () => {
    const snap = snapshot();
    expect(dozoOfferedAnswers(snap, "ada")).toBe(snap.messages);
    expect(dozoOfferedAnswers(snapshot(["allow", "deny"]))).toEqual(snapshot().messages);
    expect(dozoOfferedAnswers(null, "ada")).toBeUndefined();
    expect(offered(snapshot(["allow", "deny"]), "grace")?.[0]).toEqual([
      ["allow", "always", "allow_run", "deny"],
    ]);
  });

  it("marks another member's card the snapshot names as deny-only, still an approval card, and leaves the member's own whole", () => {
    const pay = {
      ...approval,
      approvalEffectId: "pay",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "always", label: "Always allow" },
        { id: "deny", label: "Deny" },
      ],
    };
    const login = { ...pay, approvalEffectId: "login" };
    const page = { ...pay, approvalEffectId: "page" };
    const snap = {
      othersCardAnswers: ["allow", "deny"],
      othersDenyOnly: ["pay", "page"],
      othersPayments: ["pay"],
      activeRuns: [
        { id: "graces", userId: "grace" },
        { id: "adas", userId: "ada" },
      ],
      messages: [
        { id: "m1", runId: "graces", blocks: [pay] },
        { id: "m2", runId: "graces", blocks: [login] },
        { id: "m3", runId: "graces", blocks: [page] },
      ],
    };
    const [paid, other, unread] = dozoOfferedAnswers(snap, "ada")!.map(
      (message) => message.blocks[0],
    );
    // The card says why: only a payment is called one.
    expect(paid).toMatchObject({ denyOnly: "payment" });
    expect(unread).toMatchObject({ denyOnly: "action" });
    expect(isApprovalAskBlock(paid as typeof pay)).toBe(true);
    expect("denyOnly" in other!).toBe(false);
    // A bulk answer gives it Deny alone.
    const offered = dozoOfferedAnswers(snap, "ada")!;
    expect(dozoBulkApprovalCards(offered).map((each) => each.answers)).toEqual([
      ["deny"],
      ["allow", "deny"],
      ["deny"],
    ]);
    expect(
      dozoOfferedAnswers(snap, "grace")!.some((message) => "denyOnly" in message.blocks[0]!),
    ).toBe(false);
  });
});
