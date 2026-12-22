import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { dozoPickedUp, serverHearsCaller } from "./dozo-server-hears";

describe("whether the speech server hears the caller", () => {
  it("is so when the check said it can and the provider transcribes or has not said", () => {
    expect(serverHearsCaller(true, true)).toBe(true);
    expect(serverHearsCaller(undefined, true)).toBe(true);
  });

  it("is not so without the check's word, or when the provider cannot transcribe", () => {
    expect(serverHearsCaller(true, undefined)).toBe(false);
    expect(serverHearsCaller(true, false)).toBe(false);
    expect(serverHearsCaller(false, true)).toBe(false);
  });
});

describe("a call picked up", () => {
  it("goes on once its check is back too, with what the check found", async () => {
    const check = deferred<{ serverDictation: boolean }>();
    const went = vi.fn();
    const call = dozoPickedUp(Promise.resolve(), check.promise).then(went);
    await Promise.resolve();
    expect(went).not.toHaveBeenCalled();
    check.resolve({ serverDictation: true });
    await call;
    expect(went).toHaveBeenCalledWith({ serverDictation: true });
  });

  it("waits for nothing else without a check", async () => {
    expect(await dozoPickedUp(Promise.resolve(), undefined)).toBeUndefined();
  });
});
