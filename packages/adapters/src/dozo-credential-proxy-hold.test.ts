import { describe, expect, it } from "vitest";
import { CONNECT_CREDENTIAL_PROXY } from "./credential-proxy/credential-proxy.tool-definition.js";
import {
  credentialProxySignUpHeld,
  credentialProxyWaitEnded,
} from "./dozo-credential-proxy-hold.js";
import { dozoGateContext } from "./dozo-gate-context.test-support.js";
import { markReadOutsideContent } from "./dozo-run-taint.js";

const connect = { name: CONNECT_CREDENTIAL_PROXY, executionId: "call-1" };

describe("a sign-up at the credential proxy", () => {
  it("waits for the owner once outside content entered the run", async () => {
    const ctx = dozoGateContext({ runId: "run-1" });
    expect(await credentialProxySignUpHeld(ctx, connect)).toBe(false);
    markReadOutsideContent(ctx);
    expect(await credentialProxySignUpHeld(ctx, connect)).toBe(true);
    expect(await credentialProxySignUpHeld(ctx, { ...connect, name: "shell" })).toBe(false);
  });

  it("asks nothing for a call that waits on a started one, which never starts another", async () => {
    const signUp = Promise.resolve();
    const ctx = dozoGateContext({ runId: "run-1", state: { credentialProxy: { signUp } } });
    markReadOutsideContent(ctx);
    expect(credentialProxyWaitEnded(ctx, "call-1")).toBeUndefined();
    for (const executionId of ["call-1", "call-2"])
      expect(await credentialProxySignUpHeld(ctx, { ...connect, executionId })).toBe(false);
    expect(credentialProxyWaitEnded(ctx, "call-1")).toBeUndefined();
    ctx.state.credentialProxy.signUp = undefined;
    expect(credentialProxyWaitEnded(ctx, "call-2")?.error).toContain("already ended");
    // Said once: a new call is judged again.
    expect(credentialProxyWaitEnded(ctx, "call-2")).toBeUndefined();
    expect(await credentialProxySignUpHeld(ctx, connect)).toBe(true);
  });
});
