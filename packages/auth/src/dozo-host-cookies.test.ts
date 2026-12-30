import { MOBILE_SSO_RETURN_URLS } from "@rakazo/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  challengeCookie,
  disposeFixtures,
  email,
  fixture,
  password,
  providerClaims,
} from "./dozo-signup.test-support.js";

// Better Auth's real routes over its offline memory adapter (dozo-signup.test-support.ts), with
// the brand rules that make its cookies __Host- cookies over https.
vi.mock("better-auth/adapters/prisma", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return {
    prismaAdapter: (prisma: { authData: Record<string, unknown[]> }) =>
      memoryAdapter(prisma.authData),
  };
});
vi.mock("@rakazo/db", async () => {
  const { signupPolicyFromEnv } = await import("@rakazo/core");
  return {
    siteSignupPolicy: vi.fn(async (_db: unknown, env: Parameters<typeof signupPolicyFromEnv>[0]) =>
      signupPolicyFromEnv(env),
    ),
    bootstrapSessionSpace: vi.fn(async () => ({ spaceId: "space-1" })),
    leaveInvitedSpaces: vi.fn(async () => ({ ownedOrganizationIds: [] })),
    recordSecurityEvent: vi.fn(async () => undefined),
    runAsSystem: vi.fn(async (_reason: string, run: () => unknown) => run()),
  };
});

afterEach(disposeFixtures);

const https = { origin: "https://auth.example.test", web: "https://web.example.test" };
const SESSION = "__Host-better-auth.session_token";
const LEGACY_SESSION = "__Secure-better-auth.session_token";

/** Every Set-Cookie of a response, by cookie name. */
function setCookies(response: Response) {
  return new Map(response.headers.getSetCookie().map((set) => [set.split("=")[0], set] as const));
}

/** A signed-in browser on a server over https: its cookie jar and its session token. */
async function signedIn(f: ReturnType<typeof fixture>, address = email) {
  await f.signUp(address, undefined, f.legacy);
  const response = await f.legacy.call("/sign-in/email", { email: address, password });
  expect(response.status).toBe(200);
  const token = /^[^=]+=([^;]*)/.exec(setCookies(response).get(SESSION) ?? "")?.[1];
  expect(token).toBeTruthy();
  return { response, jar: f.cookieOf(response), token: token as string };
}

describe("auth cookies over https", () => {
  it("are written as __Host- cookies: Secure, Path=/, no Domain", async () => {
    const f = fixture(https);
    const { response } = await signedIn(f);

    const names = [...setCookies(response).keys()].filter((name) => name?.includes("better-auth"));
    expect(names).toContain(SESSION);
    for (const name of names) expect(name).toMatch(/^__Host-better-auth\./);
    const session = setCookies(response).get(SESSION) as string;
    expect(session).toMatch(/; Path=\/(;|$)/);
    expect(session).toMatch(/; Secure(;|$)/);
    expect(session).toMatch(/; HttpOnly(;|$)/);
    expect(session).toMatch(/; SameSite=Lax(;|$)/);
    expect(session).not.toMatch(/domain=/i);
  });

  it("still hands a phone its bearer token", async () => {
    const f = fixture(https);
    const { response, token } = await signedIn(f);

    const bearer = response.headers.get("set-auth-token") as string;
    expect(decodeURIComponent(bearer)).toBe(decodeURIComponent(token));
    const session = await f.auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${bearer}` }),
    });
    expect(session?.user.email).toBe(email);
  });

  it("are read under the __Host- name", async () => {
    const f = fixture(https);
    const { jar } = await signedIn(f);

    expect(await f.user(jar)).toMatchObject({ email });
  });

  it("are not read under the old __Secure- name, and the old cookie is expired", async () => {
    const f = fixture(https);
    const { token } = await signedIn(f);

    const response = await f.call("/get-session", undefined, `${LEGACY_SESSION}=${token}`);

    expect(await response.json()).toBeNull();
    expect(setCookies(response).get(LEGACY_SESSION)).toMatch(
      /^[^=]+=; Max-Age=0; Path=\/;.*Secure/,
    );
  });

  it("on a call from the server itself, with no request, still answer", async () => {
    const f = fixture(https);
    await f.signUp(email, undefined, f.legacy);

    const session = await f.legacy.auth.api.signInEmail({ body: { email, password } });

    expect(session.user.email).toBe(email);
  });

  it("with a planted __Secure- session beside the browser's own, keep the browser's own", async () => {
    const f = fixture(https);
    const victim = await signedIn(f);
    const attacker = await signedIn(f, "mallory@example.test");

    // A sibling subdomain can write the old name with Domain=<parent> and a longer Path, which
    // a browser sends first.
    const cookie = `${LEGACY_SESSION}=${attacker.token}; ${SESSION}=${victim.token}`;

    expect(await f.user(cookie)).toMatchObject({ email });
  });

  it("with the same name twice, take the first one the browser sends", async () => {
    const f = fixture(https);
    const first = await signedIn(f);
    const second = await signedIn(f, "bob@example.test");

    const cookie = `${SESSION}=${first.token}; ${SESSION}=${second.token}`;

    expect(await f.user(cookie)).toMatchObject({ email });
  });

  it("are expired under the __Host- name on sign-out", async () => {
    const f = fixture(https);
    const { jar } = await signedIn(f);
    const current = await f.auth.api.getSession({ headers: new Headers({ cookie: jar }) });
    expect(current).not.toBeNull();

    const response = await f.call("/sign-out", {}, jar);

    expect(response.status).toBe(200);
    expect(f.prisma.pageApp.deleteMany).toHaveBeenCalledWith({
      where: { sessionId: current?.session.id },
    });
    expect(setCookies(response).get(SESSION)).toMatch(/^[^=]+=; Max-Age=0; Path=\/;.*Secure/);
    expect(await f.user(jar)).toBeNull();
  });

  it("carry the OAuth state, and a state under the old name is refused", async () => {
    const f = fixture({ ...https, oidc: true, signups: "true" });
    const started = await f.startProvider("oidc", providerClaims());
    expect(started.cookie).toMatch(/^__Host-better-auth\.state=/);

    const legacy = started.cookie.replace("__Host-", "__Secure-");
    const refused = await f.call(started.callback, undefined, legacy);
    expect(refused.headers.get("location")).toMatch(/error=/);
    expect(setCookies(refused).has(SESSION)).toBe(false);

    const { response, cookie } = await f.providerSignIn("oidc", providerClaims());
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).not.toMatch(/error=/);
    expect(await f.user(cookie)).toMatchObject({ email });
  });

  it("carry the passkey challenge", async () => {
    const f = fixture(https);
    const options = await f.call("/passkey/generate-authenticate-options");

    expect(challengeCookie(options)).toMatch(/^__Host-better-auth\.better-auth-passkey=/);
  });

  it("carry the hosted sign-in nonce", async () => {
    const f = fixture(https);
    const context = await f.auth.$context;

    expect(context.createAuthCookie("dozo_hosted_login").name).toBe(
      "__Host-better-auth.dozo_hosted_login",
    );
  });
});

describe("auth cookies over plain http (local development)", () => {
  it("keep the library's own names and leave a __Secure- cookie alone", async () => {
    const f = fixture();
    await f.signUp(email, undefined, f.legacy);
    const response = await f.legacy.call(
      "/sign-in/email",
      { email, password },
      `${LEGACY_SESSION}=x`,
    );

    const cookies = setCookies(response);
    expect(cookies.get("better-auth.session_token")).not.toMatch(/Secure/);
    expect(cookies.has(LEGACY_SESSION)).toBe(false);
    expect(cookies.has(SESSION)).toBe(false);
  });
});

describe("a browser sign-in finished in the phone app", () => {
  const [app] = MOBILE_SSO_RETURN_URLS;

  async function phoneSignIn(f: ReturnType<typeof fixture>, callbackURL: string, cookie = "") {
    const started = await f.startProvider("oidc", providerClaims(), { callbackURL });
    const jar = [started.cookie, cookie].filter(Boolean).join("; ");
    const response = await f.call(started.callback, undefined, jar);
    const link = new URL(response.headers.get("location") as string);
    expect(`${link.protocol}//${link.host}`).toBe(app);
    expect(link.searchParams.has("cookie")).toBe(false);
    expect(link.hash).toBe("");
    const session = setCookies(response).get(SESSION);
    expect(session).toBeTruthy();
    return { link, session, response };
  }

  it("never hands the browser session to an app link without a challenge", async () => {
    const f = fixture({ ...https, oidc: true, signups: "true" });
    const { link } = await phoneSignIn(f, app);
    expect(link.href).toBe(app);
  });

  it("exchanges the code once for the host session and expires the old name only in the browser", async () => {
    const f = fixture({ ...https, oidc: true, signups: "true" });
    const attempt = await f.call("/exact-sign-in/start", {});
    expect(attempt.status).toBe(200);
    const { verifier, challenge } = (await attempt.json()) as {
      verifier: string;
      challenge: string;
    };
    const { link, response, session } = await phoneSignIn(
      f,
      `${app}?${new URLSearchParams({ challenge })}`,
      `${LEGACY_SESSION}=stale`,
    );
    expect([...link.searchParams.keys()]).toEqual(["code"]);
    expect(setCookies(response).get(LEGACY_SESSION)).toMatch(/Max-Age=0/);
    const code = link.searchParams.get("code");
    const redeem = () => f.call("/exact-sign-in/exchange", { code, verifier });
    const exchanged = await redeem();
    expect(exchanged.status).toBe(200);
    const body = (await exchanged.json()) as { token: string; setCookies: string[] };
    expect(body.setCookies).toContain(session);
    expect(body.setCookies.some((set) => set.startsWith(`${LEGACY_SESSION}=`))).toBe(false);
    const current = await f.call("/get-session", undefined, undefined, {
      authorization: `Bearer ${body.token}`,
    });
    expect(await current.json()).toMatchObject({ user: { email } });
    expect((await redeem()).status).toBe(400);
  });
});

describe("old cookie names", () => {
  it("are expired only when they are the auth cookies' own", async () => {
    const f = fixture(https);
    const planted = Array.from({ length: 50 }, (_, i) => `__Secure-better-auth.x${i}=1`);

    const response = await f.call(
      "/get-session",
      undefined,
      [...planted, "__Secure-better-auth.state=1"].join("; "),
    );

    const expired = [...setCookies(response).keys()];
    expect(expired).toEqual(["__Secure-better-auth.state"]);
  });
});
