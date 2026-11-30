import { describe, expect, it } from "vitest";
import {
  isPortPreviewAddress,
  isPortPreviewLabel,
  isPortPreviewOriginHeader,
  isPortPreviewPath,
  isPortPreviewTarget,
  isPortPreviewToken,
  isPreviewablePort,
  newPortPreviewLabel,
  newPortPreviewToken,
  openPortPreviewGrant,
  PORT_PREVIEW_GRANT_TTL_MS,
  parsePortPreviewOrigin,
  portPreviewBindHash,
  portPreviewHolder,
  portPreviewHostLabel,
  portPreviewLabel,
  portPreviewOrigin,
  portPreviewTokenHash,
  portPreviewUrl,
  sealPortPreviewGrant,
} from "./dozo-port-preview.js";

const label = "abcdefghijklmnopqrstuvwxyz";
const nested = parsePortPreviewOrigin("https://*.preview.example.com")!;
const flat = parsePortPreviewOrigin("https://p-*.example.com")!;
const grant = {
  userId: "user",
  spaceId: "space",
  botId: "bot",
  label,
  port: 3000,
  computerId: "computer",
  botGeneration: 1,
  computerGeneration: 2,
  bindHash: "b".repeat(64),
  path: "/app?x=1",
};

describe("the preview address pattern", () => {
  it("is off when unset or empty", () => {
    expect(parsePortPreviewOrigin(undefined)).toBeNull();
    expect(parsePortPreviewOrigin("  ")).toBeNull();
    expect(portPreviewOrigin({})).toBeNull();
  });

  it("takes the label in place of the star, nested or on one level", () => {
    expect(portPreviewUrl(nested, label)).toBe(`https://${label}.preview.example.com/`);
    expect(portPreviewUrl(flat, label, "/__dozo/enter?g=x")).toBe(
      `https://p-${label}.example.com/__dozo/enter?g=x`,
    );
    expect(
      portPreviewOrigin({ DOZO_PORT_PREVIEW_ORIGIN: "HTTPS://*.Preview.Example.com:443/" }),
    ).toEqual(nested);
  });

  it("keeps a port that is not the scheme's own, and allows plain http only under localhost", () => {
    const local = parsePortPreviewOrigin("http://*.preview.localhost:5173")!;
    expect(portPreviewUrl(local, label, "")).toBe(`http://${label}.preview.localhost:5173`);
    const plain = parsePortPreviewOrigin("http://*.preview.localhost:80")!;
    expect(plain.port).toBe("");
    expect(portPreviewLabel(plain, `${label}.preview.localhost:80`)).toBe(label);
    expect(portPreviewLabel(local, `${label}.preview.localhost:5173`)).toBe(label);
  });

  it.each([
    "*.example.com",
    "https://example.com",
    "https://*.com",
    "https://a.*.example.com",
    "https://**.preview.example.com",
    "https://*.preview.example.com/path",
    "https://*_.preview.example.com",
    "https://*.-bad.example.com",
    "http://*.preview.example.com",
    "https://*.preview.example.com:0",
    "https://*.preview.example.com:70000",
  ])("refuses %s, so a mistyped setting stops the server", (value) => {
    expect(() => parsePortPreviewOrigin(value)).toThrow(/DOZO_PORT_PREVIEW_ORIGIN/);
  });
});

describe("reading a request's host", () => {
  it("names the label of a preview host only", () => {
    expect(portPreviewLabel(nested, `${label}.preview.example.com`)).toBe(label);
    expect(portPreviewLabel(nested, `${label.toUpperCase()}.PREVIEW.example.com:443`)).toBe(label);
    expect(portPreviewLabel(flat, `p-${label}.example.com`)).toBe(label);
  });

  it.each([
    undefined,
    "example.com",
    "preview.example.com",
    `${label}.preview.example.com:8443`,
    `x.${label}.preview.example.com`,
    `${label}x.preview.example.com`,
    `${label}.preview.example.com.evil.test`,
    `[::1]`,
  ])("is null for %s", (host) => {
    expect(portPreviewLabel(nested, host)).toBeNull();
  });

  it("claims every host on the pattern, valid label or not, and no other", () => {
    expect(portPreviewHostLabel(nested, "x.preview.example.com")).toBe("x");
    expect(portPreviewHostLabel(nested, "a.b.preview.example.com")).toBe("a.b");
    expect(portPreviewHostLabel(nested, "preview.example.com")).toBeNull();
    expect(portPreviewHostLabel(flat, "p-.example.com")).toBe("");
    expect(portPreviewHostLabel(nested, "example.com")).toBeNull();
    expect(portPreviewHostLabel(nested, "x.preview.example.com:8443")).toBeNull();
  });

  it("is null while previews are off", () => {
    expect(portPreviewLabel(null, `${label}.preview.example.com`)).toBeNull();
  });

  it("tells a preview's Origin header from the app's", () => {
    expect(isPortPreviewOriginHeader(nested, `https://${label}.preview.example.com`)).toBe(true);
    expect(isPortPreviewOriginHeader(nested, `http://${label}.preview.example.com`)).toBe(false);
    expect(isPortPreviewOriginHeader(nested, "https://example.com")).toBe(false);
    expect(isPortPreviewOriginHeader(nested, "null")).toBe(false);
    expect(isPortPreviewOriginHeader(nested, undefined)).toBe(false);
    expect(isPortPreviewOriginHeader(null, `https://${label}.preview.example.com`)).toBe(false);
  });
});

describe("labels, ports, tokens and targets", () => {
  it("makes random labels a DNS label can carry", () => {
    const made = newPortPreviewLabel();
    expect(isPortPreviewLabel(made)).toBe(true);
    expect(made).not.toBe(newPortPreviewLabel());
    expect(isPortPreviewLabel("short")).toBe(false);
    expect(isPortPreviewLabel(7)).toBe(false);
  });

  it("allows ports from 1024 to 65535 only", () => {
    expect([1024, 3000, 65535].every(isPreviewablePort)).toBe(true);
    expect([1023, 65536, 3000.5, "3000", 22].some(isPreviewablePort)).toBe(false);
  });

  it("keeps only a token's hash", () => {
    const token = newPortPreviewToken();
    expect(isPortPreviewToken(token)).toBe(true);
    expect(isPortPreviewToken(`${token}x`)).toBe(false);
    expect(portPreviewTokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(portPreviewTokenHash(token)).not.toContain(token);
  });

  it("takes only a private address and a previewable port", () => {
    expect(isPortPreviewAddress({ hostname: "10.214.0.2", port: 3000 })).toBe(true);
    expect(isPortPreviewAddress({ hostname: "fd00::2", port: 3000 })).toBe(true);
    expect(isPortPreviewAddress({ hostname: "93.184.216.34", port: 3000 })).toBe(false);
    expect(isPortPreviewAddress({ hostname: "169.254.169.254", port: 3000 })).toBe(false);
    expect(isPortPreviewAddress({ hostname: "evil.test", port: 3000 })).toBe(false);
    expect(isPortPreviewAddress({ hostname: "10.0.0.2", port: 80 })).toBe(false);
    expect(isPortPreviewAddress(null)).toBe(false);
  });

  it("names a target only with its computer and an opaque name of the person", () => {
    const holder = portPreviewHolder("user");
    expect(holder).toMatch(/^[0-9a-f]{32}$/);
    expect(holder).not.toContain("user");
    const target = { hostname: "10.214.0.2", port: 3000, container: "c", holder };
    expect(isPortPreviewTarget(target)).toBe(true);
    expect(isPortPreviewTarget({ ...target, container: "" })).toBe(false);
    expect(isPortPreviewTarget({ ...target, holder: "user" })).toBe(false);
    expect(isPortPreviewTarget({ ...target, hostname: "93.184.216.34" })).toBe(false);
    expect(isPortPreviewTarget(null)).toBe(false);
  });
});

describe("grants", () => {
  it("open once sealed, for a minute", () => {
    const now = 1_000_000;
    const token = sealPortPreviewGrant("secret", grant, now);
    const opened = openPortPreviewGrant("secret", token, now + PORT_PREVIEW_GRANT_TTL_MS - 1);
    expect(opened).toMatchObject({ ...grant, expiresAt: now + PORT_PREVIEW_GRANT_TTL_MS });
    expect(opened?.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(openPortPreviewGrant("secret", token, now + PORT_PREVIEW_GRANT_TTL_MS)).toBeNull();
  });

  it("carry a different nonce each time, so each is its own single use", () => {
    const a = openPortPreviewGrant("secret", sealPortPreviewGrant("secret", grant));
    const b = openPortPreviewGrant("secret", sealPortPreviewGrant("secret", grant));
    expect(a?.nonce).not.toBe(b?.nonce);
  });

  it("do not open with another secret, altered, or malformed", () => {
    const token = sealPortPreviewGrant("secret", grant);
    expect(openPortPreviewGrant("other", token)).toBeNull();
    expect(openPortPreviewGrant("", token)).toBeNull();
    const flipped = Buffer.from(token, "base64url");
    flipped[flipped.length - 1]! ^= 1;
    expect(openPortPreviewGrant("secret", flipped.toString("base64url"))).toBeNull();
    expect(openPortPreviewGrant("secret", "not a token")).toBeNull();
    expect(openPortPreviewGrant("secret", 7)).toBeNull();
  });

  it("are bound to a browser and lead back to a path of the preview only", () => {
    const later = Date.now();
    const sealed = (extra: Record<string, unknown>) =>
      openPortPreviewGrant(
        "secret",
        sealPortPreviewGrant("secret", { ...grant, ...extra } as never),
        later,
      );
    expect(sealed({})).toMatchObject({ bindHash: "b".repeat(64), path: "/app?x=1" });
    expect(sealed({ bindHash: "short" })).toBeNull();
    expect(sealed({ path: "//evil.test/" })).toBeNull();
    expect(portPreviewBindHash("x")).toMatch(/^[0-9a-f]{64}$/);
    expect(portPreviewBindHash("x")).not.toBe(portPreviewBindHash("y"));
  });

  it.each([
    ["/", true],
    ["/app/page?x=1#y", true],
    ["//evil.test/", false],
    ["/\\evil.test", false],
    ["https://evil.test/", false],
    ["evil.test", false],
    ["/a b", false],
    ["/\nx", false],
    [`/${"a".repeat(1023)}`, true],
    [`/${"a".repeat(1024)}`, false],
    ["/%01%7F%E2%82%AC", true],
    ["/\u0001", false],
    ["/\u007f", false],
    ["/\u20ac", false],
    ["/\u00e9", false],
    [7, false],
  ])("takes %j as a return path: %s", (path, ok) => {
    expect(isPortPreviewPath(path)).toBe(ok);
  });

  it("refuse to seal without a secret", () => {
    expect(() => sealPortPreviewGrant("", grant)).toThrow();
  });

  it("do not open a sealed payload that is not a whole grant", async () => {
    const { hkdfSync } = await import("node:crypto");
    const { sealAesGcm } = await import("./aes-gcm.js");
    const key = Buffer.from(
      hkdfSync("sha256", "secret", Buffer.alloc(0), "dozo-port-preview-grant", 32),
    );
    const seal = (text: string) =>
      sealAesGcm(Buffer.from(text), key, Buffer.from("dozo-port-preview-grant:v1")).toString(
        "base64url",
      );
    const later = Date.now() + 60_000;
    expect(openPortPreviewGrant("secret", seal("{"))).toBeNull();
    expect(
      openPortPreviewGrant(
        "secret",
        seal(JSON.stringify({ ...grant, nonce: "n", expiresAt: later, port: 22 })),
      ),
    ).toBeNull();
    expect(
      openPortPreviewGrant(
        "secret",
        seal(JSON.stringify({ ...grant, nonce: "", expiresAt: later })),
      ),
    ).toBeNull();
    expect(
      openPortPreviewGrant(
        "secret",
        seal(JSON.stringify({ ...grant, nonce: "n", expiresAt: later })),
      ),
    ).toMatchObject({ botId: "bot" });
  });
});
