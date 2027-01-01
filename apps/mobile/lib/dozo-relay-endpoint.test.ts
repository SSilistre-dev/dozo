import { ATTACHMENT_MAX_BYTES, RELAY_MAX_REQUEST_BODY } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { relayOrigin } from "./dozo-relay-connection";
import {
  apiBaseWarning,
  displayApiHost,
  embeddableScreenUrl,
  isRelayServer,
  relayAttachmentMaxBytes,
} from "./dozo-relay-endpoint";

const computer = relayOrigin("ab".repeat(16));

// Other test files in the shared run may switch the UI language, so the copy is not compared.

describe("endpoint helpers with a paired computer", () => {
  it("leaves direct uploads alone and keeps each paired upload under both limits", () => {
    const mib = 1024 * 1024;
    expect(relayAttachmentMaxBytes(undefined, ATTACHMENT_MAX_BYTES)).toBe(ATTACHMENT_MAX_BYTES);
    expect(relayAttachmentMaxBytes("https://app.example.invalid", 52 * mib)).toBe(52 * mib);
    expect(relayAttachmentMaxBytes(computer, 10 * mib)).toBe(10 * mib);
    const max = relayAttachmentMaxBytes(`${computer}/`, ATTACHMENT_MAX_BYTES);
    expect(max).toBe(23 * mib);
    expect(Math.ceil(max / 3) * 4 + 4096).toBeLessThanOrEqual(RELAY_MAX_REQUEST_BODY);
    expect(Math.ceil((max + mib) / 3) * 4).toBeGreaterThanOrEqual(RELAY_MAX_REQUEST_BODY);
  });

  it("tells a paired computer from any other server", () => {
    expect(isRelayServer(computer)).toBe(true);
    expect(isRelayServer(`${computer}/`)).toBe(true);
    expect(isRelayServer("https://app.example.invalid")).toBe(false);
  });

  it("names the computer instead of its internal address", () => {
    expect(displayApiHost(computer)).not.toContain(".invalid");
    expect(displayApiHost("https://app.example.invalid")).toBe("app.example.invalid");
    expect(displayApiHost("not a url")).toBe("not a url");
  });

  it("keeps Android's notification service off for a computer, and says why", () => {
    expect(apiBaseWarning(computer)).toBeTruthy();
    expect(apiBaseWarning("https://app.example.invalid")).toBeNull();
    expect(apiBaseWarning("http://public.example.com")).toBeTruthy();
  });

  it("does not load a computer's live screen in a web view", () => {
    expect(embeddableScreenUrl("https://screen.example.invalid/novnc/", computer)).toBeNull();
    expect(
      embeddableScreenUrl("https://screen.example.invalid/novnc/", "https://app.example.invalid"),
    ).toBe("https://screen.example.invalid/novnc/");
  });
});
