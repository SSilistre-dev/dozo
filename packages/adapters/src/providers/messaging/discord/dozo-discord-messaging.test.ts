import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordApiError } from "./dozo-discord-adapter.js";
import { discordDeploymentCodec, discordOutbound } from "./dozo-discord-messaging.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function mountDiscord() {
  return discordDeploymentCodec.mount(
    discordDeploymentCodec.parse({ provider: "discord", botToken: "fake-token" }),
    {},
  );
}

describe("Discord connection settings", () => {
  it("rejects a blank token and keeps the connection on by default", () => {
    expect(() => discordDeploymentCodec.parse({ provider: "discord", botToken: "   " })).toThrow();

    const config = discordDeploymentCodec.parse({ provider: "discord", botToken: "fake-token" });

    expect(config.enabled).toBe(true);
    expect(JSON.stringify(discordDeploymentCodec.summarize(config))).not.toContain("fake-token");
  });

  it.each([
    ["a user who cannot be messaged", new DiscordApiError("closed", 403, 50007), true],
    ["an unknown channel", new DiscordApiError("gone", 400, 10003), true],
    ["a revoked token", new DiscordApiError("unauthorized", 401), true],
    ["a missing resource", new DiscordApiError("not found", 404), true],
    ["a rate limit", new DiscordApiError("slow down", 429, undefined, 2), false],
    ["a Discord outage", new DiscordApiError("unavailable", 500), false],
    ["a network failure", new Error("fetch failed"), false],
    ["a non-error", { name: "DiscordApiError", status: 403 }, false],
  ])("treats %s as permanent: %s", (_case, error, permanent) => {
    expect(mountDiscord().isPermanentSendError?.(error)).toBe(permanent);
  });

  it("splits a long reply into messages Discord accepts", () => {
    const parts = discordOutbound.split!(`${"word ".repeat(900)}\n\n${"more ".repeat(400)}`);

    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(2_000);
  });
});

describe("Discord platform", () => {
  it("loads one bot for its address and channel names", async () => {
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith("/users/@me")
        ? Response.json({ id: "100000000000000001", username: "dozo-test" })
        : Response.json({ name: "general" }),
    );
    vi.stubGlobal("fetch", fetch);
    const platform = mountDiscord();

    expect(platform.address).toBeUndefined();
    expect(await platform.resolveAddress!()).toBe("@dozo-test");
    expect(await platform.fetchChannelName!("discord:500000000000000001:300000000000000001")).toBe(
      "general",
    );
    expect(await platform.resolveAddress!()).toBe("@dozo-test");

    // A second adapter instance would have no verified address of its own.
    expect(platform.address).toBe("@dozo-test");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://discord.com/api/v10/users/@me",
      "https://discord.com/api/v10/channels/300000000000000001",
    ]);
  });
});
