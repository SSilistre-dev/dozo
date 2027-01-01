// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useModelOAuthSignIn } from "./models/use-model-oauth-signin";

const models = vi.hoisted(() => ({
  beginOAuth: vi.fn(),
  cancelOAuth: vi.fn(),
  submitOAuthCode: vi.fn(),
}));
const waitForModelOAuth = vi.hoisted(() => vi.fn());
vi.mock("./query/space-rpc", () => ({ useSpaceRpc: () => ({ models }) }));
vi.mock("./platform/desktop", () => ({
  analyticsSurface: () => "web",
  desktopBridge: () => undefined,
  oauthStateOf: () => undefined,
  onDesktopOAuthCallback: vi.fn(),
}));
vi.mock("./models/model-auth", () => ({
  waitForModelOAuth,
}));

const verificationUri = "https://example.test/device";
let latest: ReturnType<typeof useModelOAuthSignIn>;
let root: Root;
let container: HTMLDivElement;
const onError = vi.fn();
function Harness() {
  latest = useModelOAuthSignIn({ onFinished: vi.fn(), onError });
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  models.beginOAuth.mockResolvedValue({
    mode: "device-code",
    loginId: "login",
    verificationUri,
    userCode: "ABCD-1234",
    expiresInSeconds: 300,
  });
  models.cancelOAuth.mockResolvedValue(undefined);
  models.submitOAuthCode.mockResolvedValue(undefined);
  waitForModelOAuth.mockImplementation(
    (_login: unknown, signal: AbortSignal) =>
      new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      ),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows connecting from submit until cancellation and waits in the sign-in's mode", async () => {
  models.beginOAuth.mockResolvedValue({
    mode: "auth-url",
    loginId: "login",
    verificationUri,
    expiresInSeconds: 300,
  });
  vi.spyOn(window, "open").mockReturnValue(null);
  await act(async () => {
    void latest.startSubscriptionSignIn({ provider: "subscription" });
  });
  expect(latest.submittingCode).toBe(false);

  await act(async () => latest.setPasteCode("pasted-code"));
  await act(async () => {
    void latest.submitOAuthCode();
  });
  expect(latest.submittingCode).toBe(true);
  expect(waitForModelOAuth).toHaveBeenCalledWith(
    expect.objectContaining({ loginId: "login", mode: "auth-url" }),
    expect.anything(),
    expect.anything(),
  );

  await act(async () => latest.cancelOAuthAttempt());
  expect(latest.submittingCode).toBe(false);
});

it("does not unlock a new exchange when the previous submit fails late", async () => {
  const first = deferred();
  const second = deferred();
  models.submitOAuthCode.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  for (const loginId of ["first", "second"]) {
    models.beginOAuth.mockResolvedValueOnce({
      mode: "auth-url",
      loginId,
      verificationUri,
      expiresInSeconds: 300,
    });
    await act(async () =>
      latest.startSubscriptionSignIn({ provider: "subscription", label: loginId }),
    );
    act(() => latest.setPasteCode("pasted-code"));
    act(() => {
      void latest.submitOAuthCode();
    });
  }
  await act(async () => first.reject(new Error("old code")));
  expect(latest.submittingCode).toBe(true);
  expect(onError).not.toHaveBeenCalled();
  await act(async () => second.reject(new Error("bad code")));
  expect(latest.submittingCode).toBe(false);
  expect(onError).toHaveBeenCalledOnce();
});

it("lets the code be submitted again after a rejected submit", async () => {
  models.beginOAuth.mockResolvedValue({
    mode: "auth-url",
    loginId: "login",
    verificationUri,
    expiresInSeconds: 300,
  });
  models.submitOAuthCode.mockRejectedValue(new Error("bad code"));
  vi.spyOn(window, "open").mockReturnValue(null);
  await act(async () => {
    void latest.startSubscriptionSignIn({ provider: "subscription" });
  });
  await act(async () => latest.setPasteCode("pasted-code"));
  await act(async () => {
    await latest.submitOAuthCode();
  });
  expect(latest.submittingCode).toBe(false);
  expect(latest.pasteCode).toBe("pasted-code");
  expect(onError).toHaveBeenCalled();
});

it("waits for a device code without a pasted code", async () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  await act(async () => {
    void latest.startSubscriptionSignIn({ provider: "subscription" });
  });
  expect(waitForModelOAuth).toHaveBeenCalledWith(
    expect.objectContaining({ loginId: "login", mode: "device-code" }),
    expect.anything(),
    expect.anything(),
  );
});
