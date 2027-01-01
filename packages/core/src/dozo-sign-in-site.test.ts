import { expect, it } from "vitest";
import { dozoSignInSite } from "./dozo-sign-in-site.js";

it("keeps only the site the paired browser opens, including the private tenant", () => {
  expect(dozoSignInSite(" login.Example.COM/path?q=private#step ")).toBe("example.com");
  expect(dozoSignInSite("HTTPS://a.alice.github.io:443/login")).toBe("alice.github.io");
  expect(dozoSignInSite("https://sub.example.co.uk")).toBe("example.co.uk");
  expect(dozoSignInSite("Bücher.de")).toBe("xn--bcher-kva.de");
});

it("refuses credentials, local addresses, ambiguous URLs and bare public suffixes", () => {
  for (const text of [
    "",
    "localhost",
    "machine.internal",
    "http://example.com",
    "javascript:alert(1)",
    "file:///tmp/a",
    "https://me@example.com",
    "https://:secret@example.com",
    "https://127.1",
    "https://[::1]",
    "203.0.113.10",
    "https://example.com:9000",
    "https://accounts.example.com\\other",
    "example.com\n/path",
    "co.uk",
    "github.io",
    "//example.com",
    "https:///example.com",
    "example.net://example.com",
    "https://example.com://other.com",
    "https://",
    "example.no-such-zone",
    "metadata.google.internal",
    "https://[",
    `example.com/${"a".repeat(2040)}`,
  ])
    expect(dozoSignInSite(text), text).toBeUndefined();
});
