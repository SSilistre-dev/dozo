import { describe, expect, it } from "vitest";
import {
  dozoCardExpiredEverywhere,
  dozoCardExpiredHere,
  dozoCardExpiryRefused,
  dozoCardProblems,
} from "./dozo-card-check.js";

const VISA = "4242 4242 4242 4242";
// Mid-month, local time: the test machine's zone does not move it to another month.
const now = new Date(2026, 11, 15, 12);

describe("dozoCardProblems", () => {
  it("finds nothing wrong with a good card, a missing security code included", () => {
    expect(dozoCardProblems({ number: VISA, expiry: "12/26", cvc: "" }, undefined, now)).toEqual(
      {},
    );
  });

  it("names each wrong field", () => {
    expect(
      dozoCardProblems(
        { number: "4242 4242 4242 4241", expiry: "13/26", cvc: "12" },
        undefined,
        now,
      ),
    ).toEqual({
      number: "invalid",
      expiry: "invalid",
      cvc: "invalid",
    });
  });

  it("calls a year past 2100 a wrong expiry, as the saved card would refuse it", () => {
    expect(dozoCardProblems({ number: VISA, expiry: "01/2199", cvc: "" }, undefined, now)).toEqual({
      expiry: "invalid",
    });
  });

  it("refuses a card whose month has passed, and keeps the one a saved card already has", () => {
    const typed = { number: VISA, expiry: "01/20", cvc: "123" };
    expect(dozoCardProblems(typed, undefined, now)).toEqual({ expiry: "expired" });
    expect(dozoCardProblems(typed, { expMonth: 1, expYear: 2020 }, now)).toEqual({});
    expect(dozoCardProblems(typed, { expMonth: 2, expYear: 2020 }, now)).toEqual({
      expiry: "expired",
    });
  });
});

describe("a card is good through the last day of its month", () => {
  it("here, in local time", () => {
    const card = { expMonth: 12, expYear: 2026 };
    expect(dozoCardExpiredHere(card, new Date(2026, 11, 31, 23, 59))).toBe(false);
    expect(dozoCardExpiredHere(card, new Date(2027, 0, 1, 0, 0))).toBe(true);
  });

  it("everywhere, so the server refuses only once no zone is still in that month", () => {
    const card = { expMonth: 12, expYear: 2026 };
    expect(dozoCardExpiredEverywhere(card, new Date("2027-01-01T11:59:00Z"))).toBe(false);
    expect(dozoCardExpiredEverywhere(card, new Date("2027-01-01T12:00:00Z"))).toBe(true);
  });

  it("refuses an expired expiry only when it is not the saved one", () => {
    const card = { expMonth: 1, expYear: 2020 };
    expect(dozoCardExpiryRefused(card, undefined, false)).toBe(false);
    expect(dozoCardExpiryRefused(card, undefined, true)).toBe(true);
    expect(dozoCardExpiryRefused(card, { expMonth: 1, expYear: 2020 }, true)).toBe(false);
  });
});
