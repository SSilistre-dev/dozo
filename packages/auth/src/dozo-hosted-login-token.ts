/** The signed login token and the hosted server's public keys that check it. */

import type { KeyObject } from "node:crypto";
import { createHash, createPublicKey, randomUUID, sign, verify } from "node:crypto";
import { deadlineSignal } from "@rakazo/core";
import { HOSTED_LOGIN_PATH } from "./dozo-hosted-login-config.js";

export const TOKEN_TYPE = "dozo-local-login+jwt";
/** The longest a token may live. */
export const TOKEN_LIFETIME_SECONDS = 60;
/** How far the local clock may be from the hosted one. The nonce bounds replay on its own. */
export const CLOCK_LEEWAY_SECONDS = 60;
/** After reading the keys failed, the next try waits this long. */
export const KEY_RETRY_SECONDS = 5;
/** The largest key list the local server reads. */
export const MAX_KEYS_BYTES = 64 * 1024;
const MAX_TOKEN_LENGTH = 4096;

const b64 = (value: Buffer | string) => Buffer.from(value).toString("base64url");

export type PublicJwk = {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  alg: "EdDSA";
  use: "sig";
};

/** The key id: the SHA-256 of the raw public key, so a key always has the same one. */
function keyId(x: string): string {
  return b64(createHash("sha256").update(Buffer.from(x, "base64url")).digest());
}

export function publicJwk(signingKey: KeyObject): PublicJwk {
  const x = String(createPublicKey(signingKey).export({ format: "jwk" }).x);
  return { kty: "OKP", crv: "Ed25519", x, kid: keyId(x), alg: "EdDSA", use: "sig" };
}

export type HostedLoginClaims = {
  v: 1;
  iss: string;
  sub: string;
  aud: string;
  email: string;
  email_verified: boolean;
  name: string;
  iat: number;
  exp: number;
  jti: string;
};

export function signLoginToken(
  signingKey: KeyObject,
  claims: Omit<HostedLoginClaims, "v" | "iat" | "exp" | "jti">,
  now = Date.now(),
): string {
  const iat = Math.floor(now / 1000);
  const header = { alg: "EdDSA", typ: TOKEN_TYPE, kid: publicJwk(signingKey).kid };
  const payload: HostedLoginClaims = {
    v: 1,
    ...claims,
    iat,
    exp: iat + TOKEN_LIFETIME_SECONDS,
    jti: randomUUID(),
  };
  const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(payload))}`;
  return `${input}.${b64(sign(null, Buffer.from(input), signingKey))}`;
}

/** Why a token was refused; the callback answers every one the same way. */
export class HostedLoginError extends Error {
  constructor(readonly reason: string) {
    super(`Hosted login refused: ${reason}`);
    this.name = "HostedLoginError";
  }
}

function json(part: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString());
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {}
  throw new HostedLoginError("malformed");
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const seconds = (value: unknown): value is number => Number.isSafeInteger(value);

/**
 * The claims of a token this issuer signed for `audience`, or a `HostedLoginError`. Only EdDSA
 * with a key the issuer publishes is accepted, whatever the header asks for.
 */
export async function verifyLoginToken(
  token: string,
  expected: {
    issuer: string;
    audience: string;
    keyFor: (kid: string) => Promise<KeyObject | null>;
  },
  now = Date.now(),
): Promise<HostedLoginClaims> {
  const parts = token.split(".");
  if (token.length > MAX_TOKEN_LENGTH || parts.length !== 3)
    throw new HostedLoginError("malformed");
  const [header = "", payload = "", signature = ""] = parts;
  const head = json(header);
  if (head.alg !== "EdDSA" || head.typ !== TOKEN_TYPE || typeof head.kid !== "string")
    throw new HostedLoginError("header");
  const key = await expected.keyFor(head.kid);
  if (!key) throw new HostedLoginError("unknown key");
  const sig = Buffer.from(signature, "base64url");
  if (sig.length !== 64 || !verify(null, Buffer.from(`${header}.${payload}`), key, sig))
    throw new HostedLoginError("signature");
  const claims = json(payload);
  if (claims.v !== 1) throw new HostedLoginError("version");
  if (claims.iss !== expected.issuer) throw new HostedLoginError("issuer");
  if (claims.aud !== expected.audience) throw new HostedLoginError("audience");
  const { iat, exp } = claims;
  if (!seconds(iat) || !seconds(exp) || exp <= iat || exp - iat > TOKEN_LIFETIME_SECONDS)
    throw new HostedLoginError("lifetime");
  const at = Math.floor(now / 1000);
  if (iat > at + CLOCK_LEEWAY_SECONDS || exp < at - CLOCK_LEEWAY_SECONDS)
    throw new HostedLoginError("expired");
  if (
    !text(claims.sub, 255) ||
    !text(claims.email, 320) ||
    !String(claims.email).includes("@") ||
    typeof claims.name !== "string" ||
    typeof claims.email_verified !== "boolean" ||
    !text(claims.jti, 64)
  )
    throw new HostedLoginError("claims");
  return claims as HostedLoginClaims;
}

/**
 * The hosted server's public keys, fetched from it over its own origin and kept in memory. A key
 * id not seen yet reads them again at once, so a key swapped in at any moment is picked up on its
 * first token (a wait after each read once refused a sign-in that came right after one, in the
 * end-to-end test of a key change); one request is shared by everyone waiting, and after a failure
 * the next waits `KEY_RETRY_SECONDS`. What bounds the reads is what reaches this: a callback,
 * which takes this browser's started sign-in and is rate limited. Only Ed25519 keys whose id
 * matches their key are kept.
 */
export function issuerKeys(issuer: string, fetcher?: typeof fetch) {
  let keys = new Map<string, KeyObject>();
  let nextReadAt = 0;
  let reading: Promise<void> | null = null;
  const read = async () => {
    const response = await (fetcher ?? fetch)(`${issuer}/api/auth${HOSTED_LOGIN_PATH}/keys`, {
      redirect: "error",
      signal: deadlineSignal(5000),
    });
    if (!response.ok) throw new Error(`Hosted login keys: HTTP ${response.status}`);
    const raw = await response.text();
    if (raw.length > MAX_KEYS_BYTES) throw new Error("Hosted login keys: answer too large");
    const body = JSON.parse(raw) as { keys?: unknown };
    const next = new Map<string, KeyObject>();
    for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
      const { kty, crv, x, kid } = (jwk ?? {}) as Record<string, unknown>;
      if (kty !== "OKP" || crv !== "Ed25519" || typeof x !== "string" || kid !== keyId(x)) continue;
      next.set(kid, createPublicKey({ key: { kty, crv, x }, format: "jwk" }));
    }
    keys = next;
  };
  return async (kid: string, now = Date.now()): Promise<KeyObject | null> => {
    if (!keys.has(kid) && !reading && now >= nextReadAt) {
      reading = read()
        .then(
          () => {
            nextReadAt = now;
          },
          (error: unknown) => {
            nextReadAt = now + KEY_RETRY_SECONDS * 1000;
            throw error;
          },
        )
        .finally(() => {
          reading = null;
        });
    }
    if (!keys.has(kid) && reading) await reading;
    return keys.get(kid) ?? null;
  };
}
