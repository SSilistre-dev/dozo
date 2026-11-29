import { openAuthSessionAsync } from "expo-web-browser";
import { expect, it, vi } from "vitest";
import { fetchMobileJson } from "../api/api";
import { continueWithSso } from "./sso";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: vi.fn(),
  WebBrowserResultType: { CANCEL: "cancel", DISMISS: "dismiss" },
}));
vi.mock("../api/api", () => ({
  authHeaders: vi.fn(async () => ({ authorization: "Bearer old-session" })),
  currentApiBase: vi.fn(() => "https://dozo.example.test"),
  fetchMobileJson: vi.fn(),
}));
vi.mock("../api/api-server", () => ({ clearSpace: vi.fn(async () => true) }));
vi.mock("../api/session", () => ({
  currentSessionGeneration: vi.fn(() => 1),
  loadSessionToken: vi.fn(async () => "old-session"),
  replaceSessionTokenIfCurrent: vi.fn(async () => true),
  rotateSessionTokenIfCurrent: vi.fn(async () => true),
  tokenFromAuthResponse: () => "new-session",
}));

it("passes an OAuth state kept in a __Host- cookie on to the sign-in browser", async () => {
  vi.mocked(fetchMobileJson)
    .mockResolvedValueOnce({
      response: new Response(null, {
        headers: {
          "set-cookie":
            "__Secure-better-auth.oauth_state=; Max-Age=0; Path=/, __Host-better-auth.oauth_state=encrypted-state; Path=/; Secure; HttpOnly",
        },
      }),
      body: { url: "https://identity.example.test/authorize?state=test-state" },
    })
    .mockResolvedValue({ response: Response.json({}), body: { user: { id: "user-1" } } });
  vi.mocked(openAuthSessionAsync).mockResolvedValue({
    type: "success",
    url: `rakazo://sign-in?cookie=${encodeURIComponent("__Host-better-auth.session_token=new-session; Path=/")}`,
  });

  await expect(continueWithSso()).resolves.toBe(true);

  const [url] = vi.mocked(openAuthSessionAsync).mock.calls[0]!;
  expect(new URL(url).searchParams.get("oauthState")).toBe("encrypted-state");
});
