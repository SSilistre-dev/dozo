import { expect, it, vi } from "vitest";

it("holds no unsaved work until the composer reports its check, then asks it each time", async () => {
  vi.resetModules();
  const { composerHoldsUnsavedWork, reportComposerWork } = await import("./dozo-unsaved-work");
  expect(composerHoldsUnsavedWork()).toBe(false);

  let typed = true;
  reportComposerWork(() => typed);
  expect(composerHoldsUnsavedWork()).toBe(true);
  typed = false;
  expect(composerHoldsUnsavedWork()).toBe(false);
});
