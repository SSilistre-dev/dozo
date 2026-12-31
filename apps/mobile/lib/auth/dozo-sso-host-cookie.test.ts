import { MOBILE_SSO_RETURN_URLS } from "@rakazo/contracts";
import { openAuthSessionAsync } from "expo-web-browser";
import { expect, it, vi } from "vitest";
import { fetchMobileJson } from "../api/api";
import { replaceSessionTokenIfCurrent } from "../api/session";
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
  replaceSessionTokenIfCurrent: vi.fn(async () => true),
}));

it("passes an OAuth state kept in a __Host- cookie on to the sign-in browser", async () => {
  vi.mocked(fetchMobileJson)
    .mockResolvedValueOnce({
      response: Response.json({}),
      body: { verifier: "app-verifier", challenge: "app-challenge" },
    })
    .mockResolvedValueOnce({
      response: new Response(null, {
        headers: {
          "set-cookie":
            "__Secure-better-auth.oauth_state=; Max-Age=0; Path=/, __Host-better-auth.oauth_state=encrypted-state; Path=/; Secure; HttpOnly",
        },
      }),
      body: { url: "https://identity.example.test/authorize?state=test-state" },
    })
    .mockResolvedValueOnce({ response: Response.json({}), body: { token: "new-session" } })
    .mockResolvedValueOnce({ response: Response.json({}), body: { user: { id: "user-1" } } });
  const [callback] = MOBILE_SSO_RETURN_URLS;
  vi.mocked(openAuthSessionAsync).mockResolvedValue({
    type: "success",
    url: `${callback}?code=one-time-code`,
  });

  await expect(continueWithSso()).resolves.toBe(true);

  const [url] = vi.mocked(openAuthSessionAsync).mock.calls[0]!;
  expect(new URL(url).searchParams.get("oauthState")).toBe("encrypted-state");
  const [, social, exchange] = vi.mocked(fetchMobileJson).mock.calls;
  expect(JSON.parse(String(social?.[1]?.body)).callbackURL).toBe(
    `${callback}?challenge=app-challenge`,
  );
  expect(new URL(String(exchange?.[0])).pathname).toBe("/api/auth/exact-sign-in/exchange");
  expect(JSON.parse(String(exchange?.[1]?.body))).toEqual({
    code: "one-time-code",
    verifier: "app-verifier",
  });
  expect(replaceSessionTokenIfCurrent).toHaveBeenCalledExactlyOnceWith(1, "new-session");
});
