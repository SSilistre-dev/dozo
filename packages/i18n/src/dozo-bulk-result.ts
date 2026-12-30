import { plural } from "@lingui/core/macro";
import type { DozoEachResult } from "@rakazo/core";
import { dozoEachCounts } from "@rakazo/core";

/** What was done in a batch, and what was not and why; nothing when every item went through. */
export function dozoBulkResultParts(results: readonly DozoEachResult[]): string[] {
  const { done, skipped, closed, refused, failed } = dozoEachCounts(results);
  if (done === results.length) return [];
  return [
    done ? plural(done, { one: "# done", other: "# done" }) : "",
    skipped ? plural(skipped, { one: "# didn't offer this", other: "# didn't offer this" }) : "",
    closed
      ? plural(closed, { one: "# was no longer waiting", other: "# were no longer waiting" })
      : "",
    refused ? plural(refused, { one: "# was refused", other: "# were refused" }) : "",
    failed
      ? plural(failed, { one: "# could not be changed", other: "# could not be changed" })
      : "",
  ].filter(Boolean);
}
