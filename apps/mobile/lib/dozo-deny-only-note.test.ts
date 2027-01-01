import { i18n } from "@lingui/core";
import { beforeEach, expect, it } from "vitest";
import { dozoCardActions, dozoDenyOnlyNote } from "./dozo-deny-only-note";

// The line on another member's card the owner may only deny (denyOnly, dozo-offered-answers.ts).

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
});

it("names a payment as one and any other deny-only card as an action", () => {
  expect(dozoDenyOnlyNote({ kind: "ask", denyOnly: "payment" })).toBe(
    "Only the member who started the request can allow this payment.",
  );
  expect(dozoDenyOnlyNote({ kind: "ask", denyOnly: "action" })).toBe(
    "Only the member who started the request can allow this action.",
  );
});

it("says nothing on a card the viewer may allow, the run's member's own included", () => {
  expect(dozoDenyOnlyNote({ kind: "ask" })).toBeUndefined();
});

it("removes Allow only for a restricted viewer and leaves the member's actions intact", () => {
  const allow = { id: "allow", label: "Confirm payment" };
  const deny = { id: "deny", label: "Decline" };
  const actions = [allow, deny];
  expect(dozoCardActions({ denyOnly: "payment" }, actions)).toEqual([deny]);
  expect(dozoCardActions({ denyOnly: "action" }, actions)).toEqual([deny]);
  expect(dozoCardActions({}, actions)).toEqual([allow, deny]);
});
