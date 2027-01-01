import { beforeEach, describe, expect, it, vi } from "vitest";
import { waitForModelOAuth } from "./models/model-auth";
import { rpc } from "./query/rpc";

vi.mock("./query/rpc", () => ({
  rpc: { models: { completeOAuth: vi.fn() } },
}));

describe("waitForModelOAuth interval", () => {
  const completeOAuth = vi.mocked(rpc.models.completeOAuth);

  beforeEach(() => {
    completeOAuth.mockReset();
  });

  it.each([
    ["auth-url", 1000],
    ["device-code", 5000],
  ] as const)("checks %s again after %i ms", async (mode, interval) => {
    vi.useFakeTimers();
    try {
      completeOAuth.mockResolvedValueOnce({ status: "pending" });
      completeOAuth.mockResolvedValueOnce({ status: "ready" });
      const waiting = waitForModelOAuth({ loginId: "login-id", expiresInSeconds: 600, mode });

      await vi.advanceTimersByTimeAsync(interval - 1);
      expect(completeOAuth).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(waiting).resolves.toMatchObject({ status: "ready" });
      expect(completeOAuth).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
