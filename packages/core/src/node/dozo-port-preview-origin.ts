import { randomBytes } from "node:crypto";

/** The one setting that holds the preview address pattern (see dozo-port-preview.ts). */
export const PORT_PREVIEW_ORIGIN_ENV = "DOZO_PORT_PREVIEW_ORIGIN";

const LABEL = /^[a-z2-7]{26}$/;
const LABEL_BYTES = 16;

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
