import type { ThreadSnapshot } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { dozoFoldTranscript } from "./dozo-fold-transcript";

const ask = {
  kind: "ask",
  approvalEffectId: "payment",
  status: "pending",
  actions: [{ id: "allow" }, { id: "always" }, { id: "deny" }],
};
const snapshot = {
  run: { id: "run", userId: "author" },
  othersCardAnswers: ["allow", "deny"],
  othersDenyOnly: ["payment"],
  othersPayments: ["payment"],
  messages: [{ id: "card", runId: "run", blocks: [ask] }],
} as unknown as ThreadSnapshot;

it("keeps the server's payment restriction on a live card and on a replacement message list", () => {
  const page = [
    { id: "receipt", blocks: [{ kind: "bot_message_sent" }] },
    { id: "reply", runId: "run", blocks: [ask] },
  ] as unknown as ThreadSnapshot["messages"];
  const live = dozoFoldTranscript(snapshot, "viewer");
  const chain = dozoFoldTranscript(snapshot, "viewer", page);
  expect(chain.messages.map((message) => message.id)).toEqual(["receipt", "reply"]);
  for (const transcript of [live, chain]) {
    expect(transcript.messages.at(-1)?.blocks[0]).toMatchObject({
      actions: [{ id: "allow" }, { id: "deny" }],
      answersOnly: true,
      denyOnly: "payment",
    });
  }
  expect(dozoFoldTranscript(snapshot, "author").messages[0]?.blocks[0]).toBe(ask);
  expect(ask.actions).toHaveLength(3);
  expect(dozoFoldTranscript(null, "viewer").messages).toEqual([]);
});
