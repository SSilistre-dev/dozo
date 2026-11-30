import { describe, expect, it, vi } from "vitest";
import { tokenFromAuthResponse } from "./session.js";

vi.mock("expo-notifications", () => ({ setBadgeCountAsync: vi.fn(async () => true) }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock("../notifications/live-notifications.js", () => ({
  stopLiveNotifications: vi.fn(async () => undefined),
}));
vi.mock("../thread/send/thread-feedback.js", () => ({ clearFailedSends: vi.fn() }));
vi.mock("./network-cache.js", () => ({ clearNetworkCache: vi.fn() }));

/** How a browser sign-in's app link hands its cookie list over (`sso.ts`). */
const fromLink = (cookie: string) =>
  tokenFromAuthResponse(new Response(null, { headers: { "set-cookie": cookie } }), null);

describe("the session a browser sign-in hands the phone", () => {
  it("is read under the __Host- name the server uses over https", () => {
    expect(
      fromLink("__Host-better-auth.session_token=new-session.sig; Max-Age=604800; Path=/; Secure"),
    ).toBe("new-session.sig");
  });

  it("skips an expiry under another name before it", () => {
    expect(
      fromLink(
        "__Secure-better-auth.session_token=; Max-Age=0; Path=/; Secure, __Host-better-auth.session_token=new-session.sig; Path=/; Secure",
      ),
    ).toBe("new-session.sig");
  });
});
