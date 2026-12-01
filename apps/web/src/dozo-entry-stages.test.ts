import { describe, expect, it } from "vitest";
import { startInStages } from "./dozo-entry-stages";

describe("startInStages", () => {
  it("starts each stage after the one before it has loaded, with a task boundary between", async () => {
    const steps: string[] = [];
    const stage = (name: string) => async () => {
      steps.push(`start ${name}`);
      await Promise.resolve();
      steps.push(`loaded ${name}`);
    };
    await startInStages([stage("a"), stage("b"), stage("c")], async () => {
      steps.push("task");
    });
    expect(steps).toEqual([
      "start a",
      "loaded a",
      "task",
      "start b",
      "loaded b",
      "task",
      "start c",
      "loaded c",
    ]);
  });

  it("stops at a stage that fails", async () => {
    const later = { started: false };
    const started = startInStages(
      [
        () => Promise.reject(new Error("missing chunk")),
        async () => {
          later.started = true;
        },
      ],
      async () => {},
    );
    await expect(started).rejects.toThrow("missing chunk");
    expect(later.started).toBe(false);
  });
});
