import { createHash, hkdfSync, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { isPrivateNetworkAddress } from "@rakazo/contracts/network-host";
import { openAesGcm, sealAesGcm } from "@rakazo/core/node/aes-gcm";

/**
 * Port previews: a web server a bot runs on its computer, opened in the person's browser at an
 * address of its own under the product's domain. The address pattern comes from one setting,
 * `DOZO_PORT_PREVIEW_ORIGIN`, with one `*` in its first label where each preview's random label
 * goes (`https://*.preview.example.com`, or `https://p-*.example.com` for one level). Unset, the
 * feature is off everywhere: no tool, no button, no route.
 */
export const PORT_PREVIEW_ORIGIN_ENV = "DOZO_PORT_PREVIEW_ORIGIN";
/** The preview's own cookie: host-only, so no other preview or the app can read or set it. */
export const PORT_PREVIEW_COOKIE = "__Host-dozo-preview";
export const PORT_PREVIEW_ENTER_PATH = "/__dozo/enter";
export const PORT_PREVIEW_ENTER_ENDPOINT = "/api/internal/dozo-port-preview/enter";
export const PORT_PREVIEW_TARGET_ENDPOINT = "/api/internal/dozo-port-preview/target";
/**
 * On the app's own origin: where a visitor with no preview session is sent, as a top-level page, so
 * the app makes a grant only with that browser's own app session.
 */
export const PORT_PREVIEW_APP_ENTER_PATH = "/api/v1/dozo/port-preview/enter";
/** Host-only on the preview origin, set with the trip to the app; the grant is bound to it. */
export const PORT_PREVIEW_BIND_COOKIE = "__Host-dozo-preview-bind";
export const PORT_PREVIEW_BIND_TTL_MS = 5 * 60_000;
export const PORT_PREVIEW_GRANT_TTL_MS = 60_000;
export const PORT_PREVIEW_SESSION_TTL_MS = 60 * 60_000;
export const PORT_PREVIEW_MIN_PORT = 1024;
export const PORT_PREVIEW_MAX_PORT = 65535;
export const PORT_PREVIEW_MAX_PORTS_PER_BOT = 5;

const LABEL = /^[a-z2-7]{26}$/;
const LABEL_BYTES = 16;
const GRANT_AAD = Buffer.from("dozo-port-preview-grant:v1");

export interface PortPreviewOrigin {
  protocol: "https:" | "http:";
  /** Host text before and after the label, lower case. */
  before: string;
  after: string;
  /** The port as it appears in the origin, or "" for the scheme's default. */
  port: string;
}

/**
 * The preview address pattern, or null when the setting is unset or empty. Anything else that is
 * not a valid pattern throws, so a server with a mistyped setting refuses to start instead of
 * serving previews somewhere unexpected. Plain http is allowed only under `localhost`, where
 * browsers still keep Secure cookies.
 */
export function parsePortPreviewOrigin(value: string | undefined): PortPreviewOrigin | null {
  const raw = value?.trim();
  if (!raw) return null;
  const match = raw.match(/^(https?):\/\/([^/:]+)(?::(\d{1,5}))?\/?$/i);
  const host = match?.[2]?.toLowerCase() ?? "";
  const labels = host.split(".");
  const first = labels[0]!;
  const star = first.indexOf("*");
  const protocol = `${match?.[1]?.toLowerCase()}:` as PortPreviewOrigin["protocol"];
  if (
    !match ||
    labels.length < 3 ||
    star < 0 ||
    first.indexOf("*", star + 1) >= 0 ||
    labels.slice(1).some((label) => !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) ||
    !/^[a-z0-9-]*$/.test(first.replace("*", "")) ||
    (protocol === "http:" && labels.at(-1) !== "localhost")
  )
    throw new Error(`${PORT_PREVIEW_ORIGIN_ENV} must look like https://*.preview.example.com`);
  const port = match[3] ?? "";
  if (port && (Number(port) < 1 || Number(port) > 65535))
    throw new Error(`${PORT_PREVIEW_ORIGIN_ENV} has an invalid port`);
  return {
    protocol,
    before: first.slice(0, star),
    after: host.slice(star + 1),
    port:
      (protocol === "https:" && port === "443") || (protocol === "http:" && port === "80")
        ? ""
        : port,
  };
}

/** The setting as this process sees it. */
export function portPreviewOrigin(env: NodeJS.ProcessEnv = process.env) {
  return parsePortPreviewOrigin(env[PORT_PREVIEW_ORIGIN_ENV]);
}

export function newPortPreviewLabel(): string {
  const bytes = randomBytes(LABEL_BYTES);
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let label = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      label += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return label + alphabet[(value << (5 - bits)) & 31];
}

export function isPortPreviewLabel(label: unknown): label is string {
  return typeof label === "string" && LABEL.test(label);
}

/** The origin a preview is served at, like `https://<label>.preview.example.com`. */
export function portPreviewUrl(origin: PortPreviewOrigin, label: string, path = "/") {
  return `${origin.protocol}//${origin.before}${label}${origin.after}${origin.port ? `:${origin.port}` : ""}${path}`;
}

/**
 * The preview label a request's Host names, or null for any other host. The port must be the
 * pattern's own, so the app's host never reads as a preview.
 */
export function portPreviewLabel(origin: PortPreviewOrigin | null, host: string | undefined) {
  const label = portPreviewHostLabel(origin, host);
  return isPortPreviewLabel(label) ? label : null;
}

/**
 * The text where a label goes when a request's Host is on the preview pattern, valid or not, or
 * null for any other host. A host on the pattern without a valid label is the proxy's to refuse,
 * never the app's to serve.
 */
export function portPreviewHostLabel(origin: PortPreviewOrigin | null, host: string | undefined) {
  if (!origin || !host) return null;
  const lower = host.trim().toLowerCase();
  const colon = lower.lastIndexOf(":");
  const name = colon >= 0 && !lower.endsWith("]") ? lower.slice(0, colon) : lower;
  const port = colon >= 0 && !lower.endsWith("]") ? lower.slice(colon + 1) : "";
  const defaultPort = origin.protocol === "https:" ? "443" : "80";
  if ((port === defaultPort ? "" : port) !== origin.port) return null;
  if (!name.startsWith(origin.before) || !name.endsWith(origin.after)) return null;
  if (name.length < origin.before.length + origin.after.length) return null;
  return name.slice(origin.before.length, name.length - origin.after.length);
}

/** Whether an Origin header names any preview: the app refuses what one of them sends. */
export function isPortPreviewOriginHeader(origin: PortPreviewOrigin | null, header: unknown) {
  if (!origin || typeof header !== "string") return false;
  const match = header.trim().match(/^(https?:)\/\/([^/]+)$/i);
  return (
    match?.[1]?.toLowerCase() === origin.protocol && portPreviewLabel(origin, match[2]) !== null
  );
}

export function isPreviewablePort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= PORT_PREVIEW_MIN_PORT &&
    port <= PORT_PREVIEW_MAX_PORT
  );
}

/** What a grant to enter one preview says: who, which bot, label and port, and which computer. */
export interface PortPreviewGrant {
  userId: string;
  spaceId: string;
  botId: string;
  label: string;
  port: number;
  computerId: string;
  botGeneration: number;
  computerGeneration: number;
  /**
   * SHA-256 of the bind cookie the preview origin set in the browser that went to the app: only
   * that browser can use the grant.
   */
  bindHash: string;
  /** Where on the preview the visitor was going, a path of its own. */
  path: string;
  /** Single use: the session made from it records this. */
  nonce: string;
  expiresAt: number;
}

export const PORT_PREVIEW_MAX_PATH = 1024;

/**
 * A path on the preview itself, as it may stand in a Location header: one leading slash, then
 * printable ASCII only (anything else percent-encoded), no backslash, and short enough for a grant.
 */
export function isPortPreviewPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= PORT_PREVIEW_MAX_PATH &&
    /^\/(?![/\\])[\x21-\x5b\x5d-\x7e]*$/.test(path)
  );
}

/** The hash a grant is bound to. */
export function portPreviewBindHash(bind: string) {
  return createHash("sha256").update(`dozo-port-preview-bind:${bind}`).digest("hex");
}

/** A key for preview grants alone, derived from the screen proxy secret. */
function grantKey(secret: string) {
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "dozo-port-preview-grant", 32));
}

export function sealPortPreviewGrant(
  secret: string,
  grant: Omit<PortPreviewGrant, "nonce" | "expiresAt">,
  now = Date.now(),
): string {
  if (!secret) throw new Error("port preview grants need a secret");
  const payload: PortPreviewGrant = {
    ...grant,
    nonce: randomBytes(16).toString("base64url"),
    expiresAt: now + PORT_PREVIEW_GRANT_TTL_MS,
  };
  return sealAesGcm(Buffer.from(JSON.stringify(payload)), grantKey(secret), GRANT_AAD).toString(
    "base64url",
  );
}

/** The grant, or null when it is forged, malformed or past its minute. */
export function openPortPreviewGrant(
  secret: string,
  token: unknown,
  now = Date.now(),
): PortPreviewGrant | null {
  if (!secret || typeof token !== "string" || !/^[A-Za-z0-9_-]{1,2048}$/.test(token)) return null;
  const plaintext = openAesGcm(Buffer.from(token, "base64url"), grantKey(secret), GRANT_AAD);
  if (!plaintext) return null;
  let grant: Partial<PortPreviewGrant>;
  try {
    grant = JSON.parse(plaintext.toString("utf8"));
  } catch {
    return null;
  }
  const strings = [grant.userId, grant.spaceId, grant.botId, grant.computerId, grant.nonce];
  if (
    strings.some((value) => typeof value !== "string" || value.length === 0) ||
    !isPortPreviewLabel(grant.label) ||
    !isPreviewablePort(grant.port) ||
    !Number.isSafeInteger(grant.botGeneration) ||
    !Number.isSafeInteger(grant.computerGeneration) ||
    !Number.isSafeInteger(grant.expiresAt) ||
    typeof grant.bindHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(grant.bindHash) ||
    !isPortPreviewPath(grant.path) ||
    (grant.expiresAt as number) <= now
  )
    return null;
  return grant as PortPreviewGrant;
}

/** A session token as the database keeps it: only its hash. */
export function portPreviewTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function newPortPreviewToken() {
  return randomBytes(32).toString("base64url");
}

export function isPortPreviewToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/**
 * Where a preview's requests go, as the API names it after its checks; never from the browser.
 * Always the computer's address on its bot's own private network.
 */
export interface PortPreviewTarget {
  hostname: string;
  port: number;
  /** The computer that holds the address, so a stream never outlives a change of computer. */
  container: string;
  /** An opaque name of the person, which the proxy counts connections by. */
  holder: string;
}

/** A private address and a previewable port. */
export function isPortPreviewAddress(value: unknown): value is { hostname: string; port: number } {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  return (
    typeof target.hostname === "string" &&
    isIP(target.hostname) !== 0 &&
    isPrivateNetworkAddress(target.hostname) &&
    isPreviewablePort(target.port)
  );
}

export function isPortPreviewTarget(value: unknown): value is PortPreviewTarget {
  const target = value as Record<string, unknown> | null;
  return (
    isPortPreviewAddress(value) &&
    typeof target?.container === "string" &&
    target.container.length > 0 &&
    typeof target.holder === "string" &&
    /^[0-9a-f]{16,64}$/.test(target.holder)
  );
}

/** The name the proxy counts one person's connections under; never the person's id itself. */
export function portPreviewHolder(userId: string) {
  return createHash("sha256")
    .update(`dozo-port-preview-holder:${userId}`)
    .digest("hex")
    .slice(0, 32);
}
