import { describe, expect, it, vi } from "vitest";
import { supervisorPortTarget } from "./dozo-port-target.js";

const computer = { providerRef: "container/1", homeKey: "bot", spaceId: "space" };
const env = {
  SANDBOX_SUPERVISOR_URL: "http://supervisor:7091/",
  SANDBOX_SUPERVISOR_TOKEN: "t".repeat(32),
};
const answer = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(
    async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );

describe("reading a port through the supervisor", () => {
  it("asks for the computer's port with the service token and the computer's identity", async () => {
    const fetchFn = answer(200, { state: "open", hostname: "10.214.0.2" });
    await expect(supervisorPortTarget(computer, 3000, env, fetchFn)).resolves.toEqual({
      state: "open",
      hostname: "10.214.0.2",
    });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://supervisor:7091/computers/container%2F1/dozo-port-target?port=3000");
    expect(init.headers).toMatchObject({
      authorization: `Bearer ${env.SANDBOX_SUPERVISOR_TOKEN}`,
      "x-rakazo-bot-id": "bot",
      "x-rakazo-space-id": "space",
    });
  });

  it("passes on what the supervisor found", async () => {
    for (const state of ["loopback", "closed", "stopped", "unavailable"])
      await expect(
        supervisorPortTarget(computer, 3000, env, answer(200, { state })),
      ).resolves.toEqual({ state });
    await expect(
      supervisorPortTarget(computer, 6080, env, answer(400, { state: "reserved" })),
    ).resolves.toEqual({ state: "reserved" });
  });

  it("takes no address that is not a private one, or from a failed answer", async () => {
    for (const fetchFn of [
      answer(200, { state: "open", hostname: "93.184.216.34" }),
      answer(200, { state: "open" }),
      answer(500, { state: "open", hostname: "10.214.0.2" }),
    ])
      await expect(supervisorPortTarget(computer, 3000, env, fetchFn)).resolves.toEqual({
        state: "unavailable",
      });
  });

  it("is unavailable when the supervisor cannot be reached or answers nonsense", async () => {
    const down = vi.fn<typeof fetch>(async () => Promise.reject(new Error("ECONNREFUSED")));
    await expect(supervisorPortTarget(computer, 3000, env, down)).resolves.toEqual({
      state: "unavailable",
    });
    await expect(
      supervisorPortTarget(computer, 3000, env, answer(502, "bad gateway")),
    ).resolves.toEqual({
      state: "unavailable",
    });
    await expect(
      supervisorPortTarget(computer, 3000, env, answer(200, { state: "open-ish" })),
    ).resolves.toEqual({
      state: "unavailable",
    });
  });

  it("uses the default supervisor address when none is set", async () => {
    const fetchFn = answer(200, { state: "closed" });
    await supervisorPortTarget(
      computer,
      3000,
      { SANDBOX_SUPERVISOR_TOKEN: env.SANDBOX_SUPERVISOR_TOKEN },
      fetchFn,
    );
    expect(fetchFn.mock.calls[0]?.[0]).toBe(
      "http://127.0.0.1:7091/computers/container%2F1/dozo-port-target?port=3000",
    );
  });
});
