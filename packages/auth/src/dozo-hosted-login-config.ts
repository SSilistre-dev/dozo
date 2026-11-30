/** What a server is, from its environment: the hosted account's issuer or a local verifier. */

import type { KeyObject } from "node:crypto";
import { createPrivateKey } from "node:crypto";

export const HOSTED_LOGIN_PATH = "/dozo/hosted-login";
/** The account provider id a hosted account is linked under on the local server. */
export const HOSTED_PROVIDER_ID = "dozo-hosted";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type HostedLoginConfig =
  | { mode: "issuer"; signingKey: KeyObject; overlapKey?: KeyObject }
  | { mode: "verifier"; issuer: string }
  | null;

/** Reads the mode from the environment; a value that cannot work stops the server at start. */
export function hostedLoginConfig(source: NodeJS.ProcessEnv = process.env): HostedLoginConfig {
  const key = source.HOSTED_LOGIN_SIGNING_KEY?.trim();
  const issuer = source.HOSTED_LOGIN_ISSUER?.trim();
  if (key && issuer)
    throw new Error("Set HOSTED_LOGIN_SIGNING_KEY or HOSTED_LOGIN_ISSUER, not both");
  const overlap = source.HOSTED_LOGIN_OVERLAP_KEY?.trim();
  if (key)
    return {
      mode: "issuer",
      signingKey: signingKeyFrom(key),
      ...(overlap ? { overlapKey: signingKeyFrom(overlap) } : {}),
    };
  if (issuer) return { mode: "verifier", issuer: issuerOrigin(issuer) };
  return null;
}

/** An Ed25519 private key as PKCS#8 PEM (newlines may be written `\n`) or base64 DER. */
export function signingKeyFrom(value: string): KeyObject {
  const pem = value.replaceAll("\\n", "\n");
  const key = pem.includes("-----BEGIN")
    ? createPrivateKey(pem)
    : createPrivateKey({ key: Buffer.from(value, "base64"), format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("HOSTED_LOGIN_SIGNING_KEY and HOSTED_LOGIN_OVERLAP_KEY must be Ed25519 keys");
  return key;
}

/** The hosted server's origin: https, or http on a loopback address for development. */
export function issuerOrigin(value: string): string {
  const url = new URL(value);
  const local = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if ((url.protocol !== "https:" && !local) || url.origin !== value.replace(/\/$/, ""))
    throw new Error("HOSTED_LOGIN_ISSUER must be an https origin, without a path");
  return url.origin;
}

/**
 * Where the hosted server may send a token: the callback path on a loopback address, any port,
 * written exactly as a URL prints it, so no other spelling of a host or path gets through.
 */
export function loopbackCallback(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const ok =
    url.href === value &&
    url.protocol === "http:" &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname === `/api/auth${HOSTED_LOGIN_PATH}/callback`;
  return ok ? url : null;
}
