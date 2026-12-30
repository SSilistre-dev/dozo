import type { DozoEachResult } from "@rakazo/core";
import { expect, it } from "vitest";
import { dozoBulkResultParts } from "./dozo-bulk-result.js";

const times = (count: number, result: DozoEachResult) =>
  Array.from({ length: count }, () => result);

it("says nothing when every item went through", () => {
  expect(dozoBulkResultParts(times(2, "done"))).toEqual([]);
});

it("counts each way an item ended, and leaves out the ways none did", () => {
  expect(
    dozoBulkResultParts([
      ...times(5, "failed"),
      ...times(4, "refused"),
      ...times(3, "closed"),
      ...times(2, "skipped"),
      ...times(1, "done"),
    ]),
  ).toEqual([
    "1 done",
    "2 didn't offer this",
    "3 were no longer waiting",
    "4 were refused",
    "5 could not be changed",
  ]);
  expect(dozoBulkResultParts(["closed"])).toEqual(["1 was no longer waiting"]);
});
