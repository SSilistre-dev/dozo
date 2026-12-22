import { expect, it, vi } from "vitest";
import { relayOrigin } from "./dozo-relay-connection";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock("expo-crypto", () => ({ getRandomValues: (array: Uint8Array) => array }));

it("puts the relay in front of the global fetch", async () => {
  const direct = vi.fn(async () => new Response("direct"));
  vi.stubGlobal("fetch", direct);
  await import("./dozo-relay-install");
  expect(globalThis.fetch).not.toBe(direct);
  expect(await (await fetch("https://app.example.invalid/")).text()).toBe("direct");
  await expect(fetch(`${relayOrigin("ab".repeat(16))}/`)).rejects.toThrow("Network request failed");
  vi.unstubAllGlobals();
});
