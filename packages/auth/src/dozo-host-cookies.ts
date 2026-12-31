import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

/**
 * Over https every cookie the auth library writes is a `__Host-` cookie: a browser keeps one only
 * when this host itself set it, Secure, with Path=/ and no Domain. A page on a subdomain of the
 * same site can still write `Domain=<parent>` cookies, so with `__Secure-` (which allows Domain) it
 * could plant its own session, OAuth state or passkey challenge under our names; `__Host-` closes
 * that. The library names a cookie `<"__Secure-" or nothing><cookiePrefix>.<name>`, so the prefix
 * goes into `cookiePrefix` and the library's own `__Secure-` is turned off. Plain http (local
 * development, the desktop's own server) keeps the library's names.
 */
export const HOST_COOKIE_PREFIX = "__Host-better-auth";
const SESSION_COOKIE = `${HOST_COOKIE_PREFIX}.session_token`;

/**
 * The names these cookies had before: never read again, and expired where a browser sends one.
 * Only these, so a page that plants many other names cannot make every answer carry as many
 * headers. A host-only expiry cannot remove a planted `Domain=` copy; that one is never read.
 */
const LEGACY_COOKIE =
  /^__Secure-better-auth\.(session_token|session_data|account_data|dont_remember|state|oauth_state|better-auth-passkey|dozo_hosted_login)$/;

export function hostCookies(baseURL: string): BetterAuthOptions["advanced"] {
  if (!baseURL.startsWith("https://")) return {};
  return {
    useSecureCookies: false,
    cookiePrefix: HOST_COOKIE_PREFIX,
    defaultCookieAttributes: { secure: true },
  };
}

function legacyCookieNames(cookie: string): Set<string> {
  const names = cookie.split(";").map((part) => String(part.split("=", 1)[0]).trim());
  return new Set(names.filter((name) => LEGACY_COOKIE.test(name)));
}

/** Run after exactSignIn so browser-only expiries stay out of the one-time code exchange. */
export function expireLegacyCookies(): BetterAuthPlugin {
  return {
    id: "dozo-host-cookies",
    hooks: {
      after: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.context.authCookies.sessionToken.name !== SESSION_COOKIE) return;
            // A call from the server itself has no request, so no browser to clean up after.
            for (const name of legacyCookieNames(ctx.headers?.get("cookie") ?? ""))
              ctx.setCookie(name, "", {
                path: "/",
                maxAge: 0,
                secure: true,
                httpOnly: true,
                sameSite: "lax",
              });
          }),
        },
      ],
    },
  };
}
